// Tells Auxin which steps of a request have begun. An OpenTelemetry SDK sends a span only once it has
// ended, so without this, long work doesn't show while it runs.
//
// Auxin loads this file through NODE_OPTIONS into a service with "Show steps while they run" on, and so
// into every Node program that service starts, npm included. It must not break, slow down or print
// anything in any of them, and does nothing where no OpenTelemetry SDK sends to Auxin. It keeps to
// ES2017, because a file that Node can't parse would stop the program.
"use strict";

/** Auxin's receiver, then its pass-throughs to Langfuse, which spans can take instead. */
const ports = (process.env.AUXIN_LIVE_PORTS || "").match(/\d+/g) || [];
const AUXIN = new RegExp(`^http://(127\\.0\\.0\\.1|localhost):(${ports.join("|")})/`);
/** Where every copy and 1.x version of @opentelemetry/api keeps what an SDK registers. */
const API = Symbol.for("opentelemetry.js.api.1");
const NO_TRACING = Symbol.for("OpenTelemetry SDK Context Key SUPPRESS_TRACING");
const KINDS = ["internal", "server", "client", "producer", "consumer"];
/** The way from a span processor to the settings of its exporter, in versions 1 and 2 of the SDK and in Langfuse's. */
const INWARD = ["processor", "_exporter", "delegate", "_delegate", "_transport", "_parameters"];
const EVERY_MS = 50;
const MAX_WAITING = 2048;
/** Auxin keeps 16 KB of a text, once it has masked secrets in it, and takes 8 MB at a time. */
const MAX_TEXT = 32 * 1024;
const MAX_BODY = 4 * 1024 * 1024;

const later = setTimeout;
/** Spans that began since the last time. */
let waiting = [];
let timer = null;
let sending = false;
let agent = null;

function quietly(run) {
  try {
    run();
  } catch (_) {
    // The service matters more than what Auxin shows of it.
  }
}

/** Calls `found` with a property's value: now if it has one, else as soon as it gets one. */
function whenSet(object, key, found) {
  if (object[key]) return found(object[key]);
  Object.defineProperty(object, key, {
    configurable: true,
    enumerable: true,
    get: () => undefined,
    set(value) {
      // An ordinary property from here on.
      Object.defineProperty(object, key, { value, configurable: true, enumerable: true, writable: true });
      quietly(() => found(value));
    },
  });
}

/** Has every tracer of this SDK report the spans it starts. */
function follow(provider) {
  const tracer = Object.getPrototypeOf(provider.getTracer("auxin"));
  const startSpan = tracer.startSpan;
  if (typeof startSpan !== "function") return;
  tracer.startSpan = function () {
    const span = startSpan.apply(this, arguments);
    quietly(() => began(span));
    return span;
  };
}

function began(span) {
  // One that isn't sampled is never sent, so its end wouldn't come.
  if (waiting.length >= MAX_WAITING || !span.isRecording() || !(span.spanContext().traceFlags & 1)) return;
  waiting.push(span);
  schedule();
}

function schedule() {
  if (timer) return;
  timer = later(flush, EVERY_MS);
  timer.unref();
}

/** Sends the spans that are still open. Most have ended by now, and the SDK sends those itself. */
function flush() {
  timer = null;
  if (sending) return schedule();
  const starts = [];
  let size = 0;
  for (const span of waiting) {
    quietly(() => {
      if (span.ended || !reachesAuxin(span)) return;
      const start = describe(span);
      size += Buffer.byteLength(start) + 1; // The comma.
      if (size < MAX_BODY) starts.push(start);
    });
  }
  waiting = [];
  if (starts.length) quietly(() => untraced(() => send(`[${starts}]`)));
}

/** Whether Auxin will get this span's end. If not, it would seem to run forever. */
function reachesAuxin(span) {
  const all = span._spanProcessor;
  return (all._spanProcessors || [all]).some(
    (p) =>
      sendsToAuxin(p) &&
      // Langfuse's processor can hide parts of a span at its end, and leaves out those that aren't about AI.
      !p.mask &&
      !(p.shouldExportSpan && p.shouldExportSpan({ otelSpan: span }) === false),
  );
}

function sendsToAuxin(processor) {
  let part = processor;
  for (let depth = 0; part && depth < 12; depth++) {
    if (typeof part.url === "string") return AUXIN.test(part.url);
    part = part[INWARD.find((key) => part[key])];
  }
  return false;
}

/** The span as JSON for Auxin's receiver, which masks secrets. */
function describe(span) {
  const { traceId, spanId } = span.spanContext();
  const start = {
    traceId,
    spanId,
    // Version 1 of the SDK has only the id.
    parentSpanId: span.parentSpanContext ? span.parentSpanContext.spanId : span.parentSpanId,
    name: String(span.name),
    kind: KINDS[span.kind],
    service: serviceName(span.resource),
    startMs: span.startTime[0] * 1e3 + span.startTime[1] / 1e6,
    attributes: Object.keys(span.attributes).map((key) => [key, span.attributes[key]]),
    // A link can be to nothing: an id of zeros, which the receiver refuses.
    links: span.links.map((l) => ({ traceId: l.context.traceId, spanId: l.context.spanId })).filter((l) => /[^0]/.test(l.traceId)),
    // Without an end once this program is gone, Auxin ends the span itself.
    pid: process.pid,
  };
  // Half an emoji, which cutting a text can leave, isn't valid JSON for the receiver. With `u`, this finds no whole ones.
  const short = (text) => text.slice(0, MAX_TEXT).replace(/[\ud800-\udfff]/gu, "\ufffd");
  return JSON.stringify(start, (_, value) => (typeof value === "string" ? short(value) : value));
}

/** The SDK can take seconds to find out where it runs. Reading `attributes` before that makes it log an error. */
function serviceName(resource) {
  const known = resource.getRawAttributes
    ? resource.getRawAttributes().find(([key, value]) => key === "service.name" && typeof value === "string")
    : Object.entries(resource.asyncAttributesPending ? resource._syncAttributes : resource.attributes).find(([key]) => key === "service.name");
  return known ? String(known[1]) : "";
}

/** Runs `run` where the SDK records nothing. */
function untraced(run) {
  const context = global[API].context;
  if (context) context.with(context.active().setValue(NO_TRACING, true), run);
  else run();
}

function send(body) {
  const http = require("http");
  agent = agent || new http.Agent({ keepAlive: true });
  // Not http.request(): the SDK replaces that one, to record and count the service's own requests.
  const request = new http.ClientRequest({
    agent,
    host: "127.0.0.1",
    port: ports[0],
    method: "POST",
    path: "/v1/auxin/start",
    headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) },
  });
  sending = true;
  request.on("close", () => (sending = false));
  // Like the timer, it doesn't keep the program from ending.
  request.on("socket", (socket) => socket.unref());
  request.on("response", (response) => response.resume());
  // Auxin may have been closed.
  request.on("error", () => undefined);
  request.setTimeout(2000, () => request.destroy());
  request.end(body);
}

// An SDK registers a proxy with the API, then puts its own provider of tracers behind it.
quietly(() => whenSet(global, API, (api) => whenSet(api, "trace", (proxy) => whenSet(proxy, "_delegate", follow))));
