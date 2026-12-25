//! OTLP/HTTP trace receiver. Services that already use an OpenTelemetry SDK export
//! spans here (Auxin launches them with `OTEL_EXPORTER_OTLP_ENDPOINT`), and flow runs
//! read them back by trace id. The Langfuse SDKs send the same thing to a path of their own.
//! gRPC (4317) is not served. Auxin's start helpers also say here when a span begins, because an SDK
//! sends it only once it has ended.

use crate::process::{is_running, now_ms};
use crate::topology::{MASK, is_secret_key, redact};
use flate2::read::GzDecoder;
use http_body_util::{BodyExt as _, Full, LengthLimitError, Limited};
use hyper::body::{Body as _, Bytes, Incoming};
use hyper::{Method, Request, Response, StatusCode, header, server::conn::http1, service::service_fn};
use hyper_util::rt::TokioIo;
use opentelemetry_proto::tonic::collector::trace::v1::ExportTraceServiceRequest;
use opentelemetry_proto::tonic::common::v1::{AnyValue, ArrayValue, KeyValue, KeyValueList, any_value::Value};
use opentelemetry_proto::tonic::trace::v1::span::Event;
use prost::Message as _;
use serde::{Deserialize, Serialize};
use std::borrow::Cow;
use std::cell::LazyCell;
use std::collections::{HashMap, HashSet, VecDeque, hash_map::Entry};
use std::convert::Infallible;
use std::io::{self, Read as _};
use std::net::{Ipv4Addr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::{Duration, UNIX_EPOCH};
use tokio::net::{TcpListener, TcpSocket};

/// Standard OTLP/HTTP port, then a fallback for when the user's own collector holds it.
pub const PORTS: [u16; 2] = [4318, 4319];
/// How long a program has to answer on one of them. All are on this machine.
#[cfg(unix)]
const ANSWER_LIMIT: Duration = Duration::from_millis(300);
/// What the Langfuse SDKs add to their base URL.
pub const LANGFUSE_TRACES: &str = "/api/public/otel/v1/traces";
/// Where the start helpers send spans that have begun.
const STARTS: &str = "/v1/auxin/start";
/// The error of a span whose program was gone before it ended.
const STOPPED: &str = "The service stopped before this finished";
/// How often to look for programs that are gone.
const LOOK_EVERY: Duration = Duration::from_millis(500);
const MAX_BODY: usize = 8 * 1024 * 1024;
const MAX_SPANS: usize = 50_000;
/// All stored spans together: AI spans carry whole prompts.
const MAX_BYTES: usize = 64 * 1024 * 1024;
const MAX_ATTRS: usize = 128;
const MAX_EVENTS: usize = 32;
const MAX_VALUE: usize = 16 * 1024;
const CUT: &str = "… (cut at 16 KB)";
/// Kept before others when a span has more than `MAX_ATTRS`: what the journey reads (src/flows/ai.ts, gaps.ts,
/// journey.ts and spans.ts), and who asked. OpenInference puts the prompt and the answer in `input.value` and `output.value`.
#[rustfmt::skip]
const KEEP_FIRST: [&str; 48] = [
    "gen_ai.", "llm.", "langfuse.", "openinference.", "input.value", "output.value", "db.", "messaging.", "http.",
    "agent.name", "tool.name", "embedding.model_name", "operation.cost", "pydantic_ai.all_messages", "final_result",
    "ai.operationId", "ai.telemetry.functionId", "ai.model.", "ai.prompt", "ai.response.", "ai.toolCall.", "ai.usage.",
    "ai.value", "ai.embedding",
    "tool_arguments", "tool_response", "session.id", "user.id", "url.", "server.", "net.peer.", "rpc.", "error.type", "exception.",
    "aws.queue_url", "aws.dynamodb.table_names", "celery.action", "celery.state", "bullmq.", "express.type", "koa.type",
    "hapi.type", "connect.type", "restify.type", "router.type", "nestjs.type", "fastify.type", "asgi.event.type",
];
/// How many service names are remembered, and how many characters of each. Test runs and one-off
/// jobs can put an id in theirs.
const MAX_SERVICES: usize = 1000;
const MAX_NAME: usize = 200;
/// How far links are followed from the traces asked for: queues in a row, and traces in all.
const MAX_LEVELS: usize = 8;
const MAX_TRACES: usize = 200;
const KINDS: [&str; 6] = ["unspecified", "internal", "server", "client", "producer", "consumer"];
const STATUSES: [&str; 3] = ["unset", "ok", "error"];
/// In the names of token counts, which are no secret although "token" is in there too.
const COUNT_KEYS: [&str; 4] = ["tokens", "token_count", "gen_ai.usage.", "langfuse.observation.usage_details"];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Span {
    pub trace_id: String,
    pub span_id: String,
    pub parent_span_id: Option<String>,
    pub name: String,
    pub kind: &'static str,
    /// Resource `service.name`, else "unknown".
    pub service: String,
    /// The library that made the span, by its OpenTelemetry scope. Empty if it doesn't say, as in a start.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub scope: String,
    /// Milliseconds since the epoch, with a sub-millisecond fraction.
    pub start_ms: f64,
    pub duration_ms: f64,
    pub status: &'static str,
    pub status_message: Option<String>,
    /// Span attributes (not resource ones), stringified and redacted.
    pub attributes: Vec<(String, String)>,
    pub links: Vec<Link>,
    /// What happened during the span; some AI SDKs put prompts and errors here.
    pub events: Vec<SpanEvent>,
    /// Begun but not ended yet, so `duration_ms` is 0. Left out of the JSON when false.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub in_progress: bool,
    /// The message it sent was read in a trace that `spans_for` left out. Without this it would seem to lie unread. Not
    /// known in the store.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub read_elsewhere: bool,
    /// The process that said so.
    #[serde(skip)]
    pub pid: Option<u32>,
}

/// What a start helper knows of a span: `Span` as it is when it begins.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Start {
    trace_id: String,
    span_id: String,
    parent_span_id: Option<String>,
    name: String,
    #[serde(default)]
    kind: String,
    #[serde(default)]
    service: String,
    start_ms: f64,
    #[serde(default)]
    attributes: Vec<(String, serde_json::Value)>,
    #[serde(default)]
    links: Vec<Link>,
    pid: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpanEvent {
    pub name: String,
    pub time_ms: f64,
    pub attributes: Vec<(String, String)>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Link {
    pub trace_id: String,
    pub span_id: String,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct Status {
    pub port: Option<u16>,
    /// True when serving on the fallback port because the standard one was taken.
    pub fallback: bool,
    pub error: Option<String>,
    pub spans: usize,
}

/// One line of the list of recent traces.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TraceSummary {
    pub trace_id: String,
    /// The first span's name, and the service it came from.
    pub root_name: String,
    pub service: String,
    pub start_ms: f64,
    /// Until the last of its work ended, in the traces its messages led to as well.
    pub duration_ms: f64,
    /// All of them, also when that is more than opening it shows.
    pub spans: usize,
    /// How many of them have begun but not ended.
    pub running: usize,
    /// Any of them failed.
    pub error: bool,
    /// Changes when opening it has something new to show, like `OtelState::revision`.
    pub revision: u64,
}

/// One trace summed up like a line of the list, whether it has one or not.
#[derive(Debug, Clone, Serialize)]
pub struct OneTrace {
    #[serde(flatten)]
    pub summary: TraceSummary,
    /// The trace whose line it is part of: its sender's, or its own.
    pub line: String,
}

/// The store, and a lock that lets one batch in at a time.
#[derive(Default)]
pub struct OtelState(Mutex<Store>, Mutex<()>);

#[derive(Default)]
struct Store {
    status: Status,
    traces: HashMap<String, Vec<Span>>,
    /// Trace ids in order of first receipt, for eviction.
    order: VecDeque<String>,
    /// Trace id → stored traces with a span that links to it.
    linked_from: HashMap<String, HashSet<String>>,
    /// Service name → when its last spans arrived, in ms since the epoch. Outlives the spans; at most
    /// `MAX_SERVICES`.
    last_seen: HashMap<String, f64>,
    /// What `traces` takes in memory: the sum of `Span::bytes`.
    bytes: usize,
    /// The programs that said a span had begun, until they are gone.
    processes: HashSet<u32>,
    changes: Changes,
}

/// Counts the changes to the store, and keeps which one was the last to each stored trace.
#[derive(Default)]
struct Changes {
    count: u64,
    last: HashMap<String, u64>,
}

impl Changes {
    fn note(&mut self, trace_id: &str) {
        self.count += 1;
        self.last.insert(trace_id.into(), self.count);
    }

    /// A message of this trace was read, which `Span::read_elsewhere` can say. Nothing to note if the trace isn't stored.
    fn note_read(&mut self, trace_id: &str) {
        if self.last.contains_key(trace_id) {
            self.note(trace_id);
        }
    }
}

impl Span {
    /// Roughly what it takes in memory.
    fn bytes(&self) -> usize {
        let len = |s: &Option<String>| s.as_ref().map_or(0, String::len);
        let attrs = |a: &[(String, String)]| size_of_val(a) + a.iter().map(|(k, v)| k.len() + v.len()).sum::<usize>();
        let texts = self.trace_id.len()
            + self.span_id.len()
            + len(&self.parent_span_id)
            + self.name.len()
            + self.service.len()
            + self.scope.len()
            + len(&self.status_message);
        let links: usize = self.links.iter().map(|l| size_of_val(l) + l.trace_id.len() + l.span_id.len()).sum();
        let events: usize = self.events.iter().map(|e| size_of_val(e) + e.name.len() + attrs(&e.attributes)).sum();
        // Links count twice, for their entries in `linked_from`.
        size_of_val(self) + texts + attrs(&self.attributes) + 2 * links + events
    }

    /// Ends a span whose program was gone at `at`.
    fn stop(&mut self, at: f64) {
        self.in_progress = false;
        self.duration_ms = (at - self.start_ms).max(0.0);
        self.status = "error";
        self.status_message = Some(STOPPED.into());
    }
}

impl Store {
    /// Puts a finished span in the place of the version that is stored. Gives back a span that isn't stored at all.
    fn finish(&mut self, span: Span) -> Option<Span> {
        let trace = self.traces.get_mut(&span.trace_id);
        let Some(known) = trace.and_then(|t| t.iter_mut().find(|s| s.span_id == span.span_id)) else { return Some(span) };
        // Starts and ends are sent apart, so a start can also come last. It has nothing to add then.
        if span.in_progress {
            return None;
        }
        self.bytes = self.bytes + span.bytes() - known.bytes();
        self.changes.note(&span.trace_id);
        self.last_seen.insert(span.service.clone(), now_ms() as f64);
        let id = span.trace_id.clone();
        for link in &span.links {
            self.linked_from.entry(link.trace_id.clone()).or_default().insert(id.clone());
            self.changes.note_read(&link.trace_id);
        }
        let before = std::mem::replace(known, span);
        for link in before.links {
            if !self.traces[&id].iter().flat_map(|s| &s.links).any(|l| l.trace_id == link.trace_id) {
                unlink(&mut self.linked_from, link.trace_id, &id);
            }
        }
        None
    }

    /// Forgets the trace that was received first. False if there is none.
    fn drop_oldest(&mut self) -> bool {
        let Some(oldest) = self.order.pop_front() else { return false };
        self.linked_from.remove(&oldest);
        self.changes.last.remove(&oldest);
        for span in self.traces.remove(&oldest).unwrap_or_default() {
            self.status.spans -= 1;
            self.bytes -= span.bytes();
            for link in span.links {
                unlink(&mut self.linked_from, link.trace_id, &oldest);
            }
        }
        true
    }
}

/// Forgets that trace `from` links to trace `to`.
fn unlink(linked_from: &mut HashMap<String, HashSet<String>>, to: String, from: &str) {
    if let Entry::Occupied(mut traces) = linked_from.entry(to) {
        traces.get_mut().remove(from);
        if traces.get().is_empty() {
            traces.remove();
        }
    }
}

impl OtelState {
    pub fn status(&self) -> Status {
        self.0.lock().unwrap().status.clone()
    }

    /// Adds only the spans that aren't stored yet, and the ends of those that had only begun. A service
    /// can send one twice: to both of Auxin's addresses, possibly at the same moment, or again after an error.
    pub(crate) fn insert_new(&self, spans: Vec<Span>) {
        let _one_at_a_time = self.1.lock().unwrap();
        let mut new = Vec::new();
        {
            let mut g = self.0.lock().unwrap();
            for span in spans {
                let Some(span) = g.finish(span) else { continue };
                g.processes.extend(span.pid);
                new.push(span);
            }
        }
        self.insert(new);
    }

    /// Ends what programs had begun that are gone now, or it would seem to run forever. Goes by the process, because
    /// a watcher such as `node --watch` outlives the program it restarts, and services can share a name. An end that a
    /// program did send but that is still on its way takes the place of this one.
    fn end_orphans(&self) {
        let _one_at_a_time = self.1.lock().unwrap();
        let mut g = self.0.lock().unwrap();
        let Store { traces, bytes, processes, changes, .. } = &mut *g;
        let gone: HashSet<u32> = processes.extract_if(|&pid| !is_running(pid)).collect();
        if gone.is_empty() {
            return;
        }
        let at = UNIX_EPOCH.elapsed().map_or(0.0, |d| d.as_secs_f64() * 1000.0);
        for span in traces.values_mut().flatten().filter(|s| s.in_progress && s.pid.is_some_and(|pid| gone.contains(&pid))) {
            *bytes -= span.bytes();
            span.stop(at);
            *bytes += span.bytes();
            changes.note(&span.trace_id);
        }
    }

    /// Keeps anyone from reading or adding spans until the result is dropped.
    #[cfg(test)]
    pub(crate) fn hold(&self) -> impl Drop + '_ {
        self.0.lock().unwrap()
    }

    fn insert(&self, spans: Vec<Span>) {
        let mut g = self.0.lock().unwrap();
        let Store { status, traces, order, linked_from, last_seen, bytes, changes, .. } = &mut *g;
        for span in spans {
            last_seen.insert(span.service.clone(), now_ms() as f64);
            changes.note(&span.trace_id);
            *bytes += span.bytes();
            for link in &span.links {
                linked_from.entry(link.trace_id.clone()).or_default().insert(span.trace_id.clone());
                changes.note_read(&link.trace_id);
            }
            traces
                .entry(span.trace_id.clone())
                .or_insert_with(|| {
                    order.push_back(span.trace_id.clone());
                    Vec::new()
                })
                .push(span);
            status.spans += 1;
        }
        if last_seen.len() > MAX_SERVICES {
            let mut oldest: Vec<(f64, String)> = last_seen.iter().map(|(name, &at)| (at, name.clone())).collect();
            oldest.sort_by(|a, b| a.0.total_cmp(&b.0));
            for (_, name) in &oldest[..oldest.len() - MAX_SERVICES] {
                last_seen.remove(name);
            }
        }
        while (g.status.spans > MAX_SPANS || g.bytes > MAX_BYTES) && g.drop_oldest() {}
    }

    /// Every span of `trace_ids`, plus the traces their messages led to, through several queues
    /// (a message consumer links to its producer's span), and the traces they link to
    /// themselves, one level back. Sorted by start.
    pub fn spans_for(&self, trace_ids: &[String]) -> Vec<Span> {
        let wanted: Vec<String> = trace_ids.iter().map(|t| t.to_lowercase()).collect();
        let g = self.0.lock().unwrap();
        let ids = Paths::new(&g).shown(wanted.iter().map(String::as_str).collect(), MAX_TRACES);
        let left_out: HashSet<&str> = ids.iter().flat_map(|id| g.readers(id)).filter(|id| !ids.contains(id)).collect();
        let read = left_out.iter().flat_map(|&id| &g.traces[id]).flat_map(|s| &s.links);
        let read: HashSet<(&str, &str)> = read.map(|l| (l.trace_id.as_str(), l.span_id.as_str())).collect();
        let spans = ids.iter().filter_map(|&id| g.traces.get(id)).flatten();
        let mut out: Vec<Span> = spans.map(|s| Span { read_elsewhere: read.contains(&(&s.trace_id, &s.span_id)), ..s.clone() }).collect();
        out.sort_by(|a, b| a.start_ms.total_cmp(&b.start_ms).then_with(|| a.trace_id.cmp(&b.trace_id)));
        out
    }

    /// Stays the same for as long as `spans_for` has nothing new to say about these traces. That it leaves one out from
    /// now on doesn't count, as the window keeps what it has.
    pub fn revision(&self, trace_ids: &[String]) -> u64 {
        let wanted: Vec<String> = trace_ids.iter().map(|t| t.to_lowercase()).collect();
        let g = self.0.lock().unwrap();
        g.last_change(&Paths::new(&g).shown(wanted.iter().map(String::as_str).collect(), MAX_TRACES))
    }

    /// The `limit` traces received last, newest start first. A trace that opening another one
    /// shows, such as a queue worker's, is counted in that one and not listed itself.
    pub fn recent(&self, limit: usize) -> Vec<TraceSummary> {
        let g = self.0.lock().unwrap();
        let mut paths = Paths::new(&g);
        let mut shown: HashSet<&str> = HashSet::new();
        let mut out: Vec<TraceSummary> = Vec::new();
        for id in g.order.iter().rev() {
            if out.len() == limit {
                break;
            }
            if shown.contains(id.as_str()) {
                continue;
            }
            let line = paths.origin(id);
            let ids = paths.shown(HashSet::from([line]), usize::MAX);
            out.push(g.summary(line, &ids));
            shown.extend(ids);
        }
        out.sort_by(|a, b| b.start_ms.total_cmp(&a.start_ms));
        out
    }

    /// Follows one trace whose line may be gone: newer ones took its place, or it became part of its
    /// sender's. `None` when it is no longer kept.
    pub fn trace(&self, id: &str) -> Option<OneTrace> {
        let g = self.0.lock().unwrap();
        let (id, _) = g.traces.get_key_value(id)?;
        let mut paths = Paths::new(&g);
        Some(OneTrace { summary: g.summary(id, &paths.shown(HashSet::from([id.as_str()]), usize::MAX)), line: paths.origin(id).into() })
    }

    /// When each service's last spans arrived, by the name in its spans.
    pub fn last_seen(&self) -> HashMap<String, f64> {
        self.0.lock().unwrap().last_seen.clone()
    }
}

impl Store {
    fn started(&self, id: &str) -> f64 {
        self.traces.get(id).and_then(|t| t.first()).map_or(0.0, |s| s.start_ms)
    }

    fn failed(&self, id: &str) -> bool {
        self.traces.get(id).is_some_and(|t| t.iter().any(|s| s.status == "error"))
    }

    /// The number of the last change to any of these traces.
    fn last_change(&self, ids: &HashSet<&str>) -> u64 {
        ids.iter().filter_map(|&id| self.changes.last.get(id)).max().copied().unwrap_or(0)
    }

    /// The messages this trace read from other stored ones, and the spans that read them. If one of those traces was
    /// dropped and then went on, what was read before is gone, and `readers` no longer knows of it. The two have to agree:
    /// what goes both ways looks for loops.
    fn read_by<'a>(&'a self, id: &'a str) -> impl Iterator<Item = (&'a Span, &'a Link)> {
        let is_known = move |to: &str| to != id && self.traces.contains_key(to) && self.linked_from.get(to).is_some_and(|r| r.contains(id));
        self.traces.get(id).into_iter().flatten().flat_map(|s| s.links.iter().map(move |l| (s, l))).filter(move |(_, l)| is_known(&l.trace_id))
    }

    /// The stored traces whose messages this one read.
    fn senders<'a>(&'a self, id: &'a str) -> impl Iterator<Item = &'a str> {
        self.read_by(id).map(|(_, l)| l.trace_id.as_str())
    }

    /// The stored traces that read messages of this one.
    fn readers(&self, id: &str) -> impl Iterator<Item = &str> {
        self.linked_from.get(id).into_iter().flatten().map(String::as_str)
    }

    /// The first span of the stored trace `id`.
    fn root(&self, id: &str) -> &Span {
        let spans = &self.traces[id];
        let known: HashSet<&str> = spans.iter().map(|s| s.span_id.as_str()).collect();
        let nested = |s: &Span| s.parent_span_id.as_deref().is_some_and(|p| known.contains(p));
        // By parent before time: a span and its child can start in the same millisecond.
        spans.iter().min_by(|a, b| nested(a).cmp(&nested(b)).then(a.start_ms.total_cmp(&b.start_ms))).expect("a stored trace has spans")
    }

    /// Sums up the stored trace `id` and the traces `related` to it.
    fn summary(&self, id: &str, related: &HashSet<&str>) -> TraceSummary {
        let root = self.root(id);
        let (mut spans, mut running, mut end, mut error) = (0, 0, root.start_ms, false);
        for s in related.iter().filter_map(|&id| self.traces.get(id)).flatten() {
            spans += 1;
            running += usize::from(s.in_progress);
            end = end.max(s.start_ms + s.duration_ms);
            error |= s.status == "error";
        }
        TraceSummary {
            trace_id: id.into(),
            root_name: title(root),
            service: root.service.clone(),
            start_ms: root.start_ms,
            duration_ms: end - root.start_ms,
            spans,
            running,
            error,
            revision: self.last_change(related),
        }
    }
}

/// Which traces led to which, without replies. Found out only for the traces one asks about and what those led to, and
/// once for each, as a full store has tens of thousands.
struct Paths<'a> {
    store: &'a Store,
    /// Trace id → the traces that it led to.
    readers: HashMap<&'a str, Vec<&'a str>>,
    /// Who sent a reply, and who read it.
    replies: HashSet<(&'a str, &'a str)>,
    /// For each loop that is left without the replies and that nothing else led to, the trace that stands for it.
    firsts: HashSet<&'a str>,
}

/// A message that a trace read.
#[derive(Clone, Copy)]
struct Read<'a> {
    from: &'a str,
    /// The span that read it.
    by: &'a str,
    /// At the earliest and at the latest.
    sent: (f64, f64),
    /// At the earliest.
    at: f64,
}

impl<'a> Paths<'a> {
    fn new(store: &'a Store) -> Self {
        Self { store, readers: HashMap::new(), replies: HashSet::new(), firsts: HashSet::new() }
    }

    fn look_at(&mut self, id: &'a str) {
        let mut new = Vec::new();
        let mut todo = vec![id];
        while let Some(id) = todo.pop() {
            if let Entry::Vacant(readers) = self.readers.entry(id) {
                todo.extend(readers.insert(self.store.readers(id).collect()).iter());
                new.push(id);
            }
        }
        // All of a loop is here, or was before: each of its traces led to the others.
        for traces in self.loops(&new) {
            self.find_replies(&traces);
        }
        for &id in &new {
            self.readers.entry(id).and_modify(|readers| readers.retain(|r| !self.replies.contains(&(id, *r))));
        }
        // What still goes round has no beginning. One stands for it, unless something else led to it.
        for traces in self.loops(&new) {
            if traces.iter().all(|id| self.led_by(id).all(|s| traces.contains(s))) {
                // Most likely to have asked is one that began with a call, and least likely one that began by reading a message.
                let key = |&id: &&'a str| {
                    let root = self.store.root(id);
                    (root.kind == "consumer", root.kind != "server", root.start_ms, id)
                };
                let first = traces.iter().map(key).min_by(|a, b| (a.0, a.1).cmp(&(b.0, b.1)).then(a.2.total_cmp(&b.2)).then(a.3.cmp(b.3)));
                self.firsts.extend(first.map(|(.., id)| id));
            }
        }
    }

    /// The groups among `ids` whose traces all led to each other.
    fn loops(&self, ids: &[&'a str]) -> Vec<HashSet<&'a str>> {
        let mut left: HashSet<&str> = ids.iter().copied().filter(|id| !self.readers[id].is_empty() && self.led_by(id).next().is_some()).collect();
        // Kosaraju's algorithm: walk down from every trace, then up from each, beginning with the one that was finished last.
        // That is one pass each. It matters, as this runs several times a second while spans wait to be let in.
        let mut finished = Vec::new();
        let mut seen = HashSet::new();
        let mut todo: Vec<(&str, bool)> = left.iter().map(|&id| (id, false)).collect();
        while let Some((id, is_finished)) = todo.pop() {
            if is_finished {
                finished.push(id);
            } else if seen.insert(id) {
                todo.push((id, true));
                todo.extend(self.readers[id].iter().filter(|r| left.contains(*r)).map(|&r| (r, false)));
            }
        }
        let mut loops = Vec::new();
        for id in finished.into_iter().rev() {
            let mut group = HashSet::new();
            let mut todo = vec![id];
            while let Some(id) = todo.pop() {
                if left.remove(id) {
                    group.insert(id);
                    todo.extend(self.led_by(id));
                }
            }
            if group.len() > 1 {
                loops.push(group);
            }
        }
        loops
    }

    /// A request that asks others and reads their replies links to them just as they link to it. A message counts as a
    /// reply if its sender had read one of its reader's before, so of two that both asked the other, only the first one
    /// did. `traces` all led to each other.
    fn find_replies(&mut self, traces: &HashSet<&'a str>) {
        let store = self.store;
        // When each message was sent, at the earliest and at the latest. That is when its span began, but a span that
        // reads messages too can have begun long before, to wait for one.
        let time = |s: &'a Span| (s.start_ms, if s.links.is_empty() { s.start_ms } else { f64::INFINITY });
        let spans = traces.iter().flat_map(|&id| &store.traces[id]);
        let sent: HashMap<(&str, &str), (f64, f64)> = spans.map(|s| ((s.trace_id.as_str(), s.span_id.as_str()), time(s))).collect();
        // What each trace read, the earliest first, what each of its spans read, what it read first of each other one, and
        // when anyone first read something of it.
        let mut reads: HashMap<&str, Vec<Read>> = HashMap::new();
        let mut together: HashMap<(&str, &str), Vec<Read>> = HashMap::new();
        let mut first: HashMap<(&str, &str), Read> = HashMap::new();
        let mut first_read: HashMap<&str, f64> = HashMap::new();
        for &id in traces {
            let in_loop = store.read_by(id).filter(|(_, l)| traces.contains(l.trace_id.as_str()));
            let read = in_loop.map(|(s, l)| {
                let sent = sent.get(&(l.trace_id.as_str(), l.span_id.as_str())).copied().unwrap_or((f64::NEG_INFINITY, f64::INFINITY));
                // A span can have begun to wait before the message was sent.
                Read { from: &l.trace_id, by: &s.span_id, sent, at: s.start_ms.max(sent.0) }
            });
            let mut read: Vec<Read> = read.collect();
            read.sort_by(|a, b| a.at.total_cmp(&b.at));
            for r in &read {
                together.entry((id, r.by)).or_default().push(*r);
                first.entry((id, r.from)).or_insert(*r);
                first_read.entry(r.from).and_modify(|at| *at = at.min(r.at)).or_insert(r.at);
            }
            reads.insert(id, read);
        }
        // When `id` asked for what `r` brought it, at the latest. Node gives whole milliseconds, so less than one apart is
        // no order.
        let asked = |id: &str, r: &Read<'a>| {
            let mut level = vec![(r.from, r.sent.1 + 1.0)];
            let mut seen = HashSet::new();
            // Each service that one asks before it answers makes two more levels.
            for _ in 0..MAX_TRACES {
                for (from, until) in std::mem::take(&mut level) {
                    if let Some(question) = first.get(&(from, id)) {
                        if question.at < until {
                            return Some(question.sent.1);
                        }
                        continue;
                    }
                    // It never read anything of `id` itself, but what it heard last may have passed it on. If one span read
                    // several messages then, each of them may have.
                    let before = reads[from].partition_point(|r| r.at < until);
                    let last = reads[from][..before].last().filter(|last| seen.insert((from, last.by)));
                    let heard = last.into_iter().flat_map(|last| together[&(from, last.by)].iter().rev());
                    let sent = heard.filter(|r| r.at < until).map(|r| (r.from, until.min(r.sent.1 + 1.0)));
                    // Not back to when nobody had read anything of `id` yet, as that would go through all that is stored.
                    level.extend(sent.filter(|(_, until)| *until > first_read[id]));
                }
            }
            None
        };
        // One that began with a call isn't a worker. Only looked at if the times don't say.
        let called: LazyCell<HashSet<&str>, _> = LazyCell::new(|| traces.iter().copied().filter(|id| store.root(id).kind == "server").collect());
        let is_reply = |id: &str, r: &Read<'a>| asked(id, r).is_some_and(|at| at + 1.0 <= r.at || called.contains(id) && !called.contains(r.from));
        for (&id, read) in &reads {
            let led_by: HashSet<&str> = read.iter().filter(|r| !is_reply(id, r)).map(|r| r.from).collect();
            self.replies.extend(read.iter().filter(|r| !led_by.contains(r.from)).map(|r| (r.from, id)));
        }
    }

    fn readers(&mut self, id: &'a str) -> &[&'a str] {
        self.look_at(id);
        &self.readers[id]
    }

    fn senders(&mut self, id: &'a str) -> Vec<&'a str> {
        self.look_at(id);
        self.led_by(id).collect()
    }

    /// The traces that led to this one, as far as is known by now.
    fn led_by(&self, id: &'a str) -> impl Iterator<Item = &'a str> {
        self.store.senders(id).filter(move |s| !self.replies.contains(&(*s, id)))
    }

    /// `wanted` and the traces their messages led to, `max` in all, and one level back.
    fn shown(&mut self, wanted: HashSet<&'a str>, max: usize) -> HashSet<&'a str> {
        let store = self.store;
        let mut found = wanted.clone();
        let mut ids: Vec<&str> = wanted.iter().copied().collect();
        let mut level = 0;
        for _ in 0..MAX_LEVELS {
            let from = ids[level..].iter().flat_map(|id| self.readers(id).to_vec());
            let mut next: Vec<(f64, &str)> = from.filter(|&id| found.insert(id)).map(|id| (store.started(id), id)).collect();
            next.sort_by(|a, b| a.0.total_cmp(&b.0).then_with(|| a.1.cmp(b.1)));
            level = ids.len();
            ids.extend(next.into_iter().map(|(_, id)| id));
        }
        if ids.len() > max {
            // Failed ones first, as they are what one looks for. Then the nearest and earliest, so that
            // every read shows the same ones.
            ids.sort_by_cached_key(|id| !wanted.contains(id) && !store.failed(id));
            ids.truncate(max.max(wanted.len()));
        }
        // Back from the wanted traces only: a batch reader's other senders are other requests.
        ids.extend(wanted.iter().flat_map(|id| self.senders(id)));
        ids.into_iter().collect()
    }

    /// The trace that led to this one, as far up as `shown` follows links down: the nearest that nothing led to.
    fn origin(&mut self, id: &'a str) -> &'a str {
        let mut found = HashSet::from([id]);
        let mut level = vec![id];
        for _ in 0..MAX_LEVELS {
            if let Some(top) = level.iter().find(|t| self.senders(t).is_empty() || self.firsts.contains(*t)) {
                return top;
            }
            level = level.into_iter().flat_map(|t| self.senders(t)).filter(|&t| found.insert(t)).collect();
        }
        level.first().unwrap_or(&id)
    }
}

/// A span's name, with the path when the SDK knew no route and named it after the HTTP method alone.
fn title(s: &Span) -> String {
    let path = ["url.path", "http.target"].iter().find_map(|k| s.attributes.iter().find(|(name, _)| name == k));
    match path.and_then(|(_, p)| p.split('?').next()) {
        Some(path) if s.name.bytes().all(|b| b.is_ascii_uppercase()) => format!("{} {path}", s.name),
        _ => s.name.clone(),
    }
}

/// Serves on the first free port of `PORTS` until the app exits; failure only shows in `otel_status`.
pub async fn run(state: Arc<OtelState>) {
    if let Some(listener) = bind(&state, &PORTS).await {
        serve(listener, state).await;
    }
}

/// Binds loopback on the first free port and records the outcome. Must run inside the tokio runtime.
async fn bind(state: &OtelState, ports: &[u16]) -> Option<TcpListener> {
    let mut errors = Vec::new();
    for (i, &port) in ports.iter().enumerate() {
        match listen(port).await {
            Ok(listener) => {
                let status = &mut state.0.lock().unwrap().status;
                status.port = listener.local_addr().ok().map(|a| a.port());
                status.fallback = i > 0;
                return Some(listener);
            }
            Err(e) => errors.push(format!("127.0.0.1:{port}: {e}")),
        }
    }
    state.0.lock().unwrap().status.error = Some(format!("OTLP receiver is off: {}", errors.join("; ")));
    None
}

/// Listens on loopback at `port`, unless another program does.
async fn listen(port: u16) -> io::Result<TcpListener> {
    let address = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let socket = TcpSocket::new_v4()?;
    // Connections to an Auxin that has just been closed keep the port busy for up to a minute, unless SO_REUSEADDR is
    // set. On macOS that would also let us shadow a collector listening on 0.0.0.0, so only if nobody answers.
    #[cfg(unix)]
    if let Ok(Err(e)) = tokio::time::timeout(ANSWER_LIMIT, tokio::net::TcpStream::connect(address)).await
        && e.kind() == io::ErrorKind::ConnectionRefused
    {
        socket.set_reuseaddr(true)?;
    }
    socket.bind(address)?;
    socket.listen(128)
}

async fn serve(listener: TcpListener, state: Arc<OtelState>) {
    let orphans = state.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(LOOK_EVERY).await;
            orphans.end_orphans();
        }
    });
    loop {
        let Ok((stream, _)) = listener.accept().await else {
            // Out of file descriptors and the like; don't spin.
            tokio::time::sleep(Duration::from_millis(100)).await;
            continue;
        };
        let state = state.clone();
        tauri::async_runtime::spawn(async move {
            let svc = service_fn(move |req| handle(state.clone(), req));
            let _ = http1::Builder::new().serve_connection(TokioIo::new(stream), svc).await;
        });
    }
}

async fn handle(state: Arc<OtelState>, req: Request<Incoming>) -> Result<Response<Full<Bytes>>, Infallible> {
    let ctype = req.headers().get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("").to_ascii_lowercase();
    let json = ctype.starts_with("application/json");
    // Exporters send OTLP content types and no Origin. A web page can POST to localhost only as a
    // "simple" request (text/plain, forms) and always sends an Origin, so both are refused.
    let from_browser = req.headers().contains_key(header::ORIGIN);
    let otlp = json || ctype.starts_with("application/x-protobuf");
    let code = match (req.method(), req.uri().path()) {
        (&Method::POST, _) if from_browser => StatusCode::FORBIDDEN,
        (&Method::POST, "/v1/traces" | LANGFUSE_TRACES | "/v1/metrics" | "/v1/logs") if !otlp => StatusCode::UNSUPPORTED_MEDIA_TYPE,
        (&Method::POST, STARTS) if !json => StatusCode::UNSUPPORTED_MEDIA_TYPE,
        (&Method::POST, "/v1/traces" | LANGFUSE_TRACES) => store(state, req, move |body, gzip| decode(body, json, gzip)).await,
        (&Method::POST, STARTS) => store(state, req, decode_starts).await,
        // Accepted and dropped so exporters configured for all signals don't log errors.
        (&Method::POST, "/v1/metrics" | "/v1/logs") => StatusCode::OK,
        _ => StatusCode::NOT_FOUND,
    };
    // An empty Export*ServiceResponse: no bytes in protobuf, `{}` in JSON.
    let body = if code == StatusCode::OK && json { Bytes::from_static(b"{}") } else { Bytes::new() };
    let ctype = if json { "application/json" } else { "application/x-protobuf" };
    Ok(Response::builder().status(code).header(header::CONTENT_TYPE, ctype).body(Full::new(body)).unwrap())
}

/// Adds the spans that `decode` finds in a request's body, which it is also told whether to unzip. On another thread:
/// a long prompt takes a while to mask, and the store can be busy.
async fn store(
    state: Arc<OtelState>,
    req: Request<Incoming>,
    decode: impl FnOnce(&[u8], bool) -> Result<Vec<Span>, StatusCode> + Send + 'static,
) -> StatusCode {
    let (body, gzip) = match receive(req).await {
        Ok(received) => received,
        Err(code) => return code,
    };
    let stored = tauri::async_runtime::spawn_blocking(move || decode(&body, gzip).map(|spans| state.insert_new(spans))).await;
    match stored {
        Ok(Ok(())) => StatusCode::OK,
        Ok(Err(code)) => code,
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR,
    }
}

/// A request's body as it was sent, and whether it is zipped.
async fn receive(req: Request<Incoming>) -> Result<(Bytes, bool), StatusCode> {
    if req.body().size_hint().lower() > MAX_BODY as u64 {
        return Err(StatusCode::PAYLOAD_TOO_LARGE);
    }
    let gzip = req.headers().get(header::CONTENT_ENCODING).is_some_and(|v| v.as_bytes().eq_ignore_ascii_case(b"gzip"));
    match Limited::new(req.into_body(), MAX_BODY).collect().await {
        Ok(b) => Ok((b.to_bytes(), gzip)),
        Err(e) if e.is::<LengthLimitError>() => Err(StatusCode::PAYLOAD_TOO_LARGE),
        Err(_) => Err(StatusCode::BAD_REQUEST),
    }
}

/// The spans in the body of an export request.
pub(crate) fn decode(body: &[u8], json: bool, gzip: bool) -> Result<Vec<Span>, StatusCode> {
    let body = unpack(body, gzip)?;
    let req = if json { serde_json::from_slice(&body).ok().or_else(|| with_odd_numbers(&body)) } else { ExportTraceServiceRequest::decode(&*body).ok() };
    req.map(flatten).ok_or(StatusCode::BAD_REQUEST)
}

/// An export request in JSON whose attributes have a number that JSON has no way to write. OTLP has it as a text
/// (`{"doubleValue":"NaN"}`), which isn't a number to the parser. Read as a text here, it doesn't cost the whole request.
fn with_odd_numbers(body: &[u8]) -> Option<ExportTraceServiceRequest> {
    use serde_json::Value as Json;
    fn mend(v: &mut Json) {
        match v {
            Json::Array(a) => a.iter_mut().for_each(mend),
            Json::Object(o) => match o.remove("doubleValue") {
                Some(Json::String(n)) => *v = serde_json::json!({ "stringValue": n }),
                Some(n) => *v = serde_json::json!({ "doubleValue": n }),
                None => o.values_mut().for_each(mend),
            },
            _ => {}
        }
    }
    let mut request = serde_json::from_slice(body).ok()?;
    mend(&mut request);
    serde_json::from_value(request).ok()
}

/// The spans in what a start helper sends: one start, or a list of them.
pub(crate) fn decode_starts(body: &[u8], gzip: bool) -> Result<Vec<Span>, StatusCode> {
    let body = unpack(body, gzip)?;
    let starts: Vec<Start> =
        serde_json::from_slice(&body).or_else(|_| serde_json::from_slice(&body).map(|one| vec![one])).map_err(|_| StatusCode::BAD_REQUEST)?;
    starts.into_iter().map(begun).collect::<Option<_>>().ok_or(StatusCode::BAD_REQUEST)
}

fn unpack(body: &[u8], gzip: bool) -> Result<Cow<'_, [u8]>, StatusCode> {
    if body.len() > MAX_BODY {
        return Err(StatusCode::PAYLOAD_TOO_LARGE);
    }
    if !gzip {
        return Ok(body.into());
    }
    let mut out = Vec::new();
    GzDecoder::new(body).take(MAX_BODY as u64 + 1).read_to_end(&mut out).map_err(|_| StatusCode::BAD_REQUEST)?;
    if out.len() > MAX_BODY { Err(StatusCode::PAYLOAD_TOO_LARGE) } else { Ok(out.into()) }
}

fn flatten(req: ExportTraceServiceRequest) -> Vec<Span> {
    let mut out = Vec::new();
    for rs in req.resource_spans {
        let service = rs.resource.iter().flat_map(|r| &r.attributes).find(|kv| kv.key == "service.name").map(|kv| text(kv.value.as_ref()));
        let service: String = service.filter(|s| !s.is_empty()).unwrap_or_else(|| "unknown".into()).chars().take(MAX_NAME).collect();
        for ss in rs.scope_spans {
            let scope = ss.scope.map(|s| s.name).unwrap_or_default();
            for s in ss.spans {
                let given = s.status.unwrap_or_default();
                let mut status = *STATUSES.get(given.code as usize).unwrap_or(&STATUSES[0]);
                let mut status_message = Some(cut(redact(&given.message))).filter(|m| !m.is_empty());
                let events = events(&s.events);
                // BullMQ says that a job failed in an event only, and leaves the span's status alone.
                // It's known by the reason: any code may name an event "job failed", and the scope can be set.
                if let Some((_, reason)) = events.iter().flat_map(|e| &e.attributes).find(|(k, _)| k == "bullmq.job.failed.reason") {
                    status = "error";
                    status_message = status_message.or_else(|| Some(reason.clone()));
                }
                out.push(Span {
                    trace_id: hex(&s.trace_id),
                    span_id: hex(&s.span_id),
                    parent_span_id: Some(hex(&s.parent_span_id)).filter(|p| !p.is_empty()),
                    name: cut(redact(&s.name)),
                    kind: KINDS.get(s.kind as usize).unwrap_or(&KINDS[0]),
                    service: service.clone(),
                    scope: scope.clone(),
                    start_ms: millis(s.start_time_unix_nano),
                    duration_ms: s.end_time_unix_nano.saturating_sub(s.start_time_unix_nano) as f64 / 1e6,
                    status,
                    status_message,
                    attributes: attributes(&s.attributes),
                    links: s.links.iter().map(|l| Link { trace_id: hex(&l.trace_id), span_id: hex(&l.span_id) }).collect(),
                    events,
                    in_progress: false,
                    read_elsewhere: false,
                    pid: None,
                });
            }
        }
    }
    out
}

/// A start as a span that is still open. None if one of its ids isn't one.
fn begun(s: Start) -> Option<Span> {
    let link = |l: Link| Some(Link { trace_id: id(&l.trace_id, 32)?, span_id: id(&l.span_id, 16)? });
    // As the SDK's own export would give them, so they read the same before and after the span ends.
    let known: Vec<KeyValue> = s.attributes.into_iter().map(|(key, v)| KeyValue { key, value: Some(any_value(v)), ..Default::default() }).collect();
    Some(Span {
        trace_id: id(&s.trace_id, 32)?,
        span_id: id(&s.span_id, 16)?,
        parent_span_id: match s.parent_span_id.as_deref() {
            None | Some("") => None,
            Some(parent) => Some(id(parent, 16)?),
        },
        name: cut(redact(&s.name)),
        kind: KINDS.iter().find(|k| k.eq_ignore_ascii_case(&s.kind)).unwrap_or(&KINDS[0]),
        service: Some(s.service).filter(|n| !n.is_empty()).unwrap_or_else(|| "unknown".into()).chars().take(MAX_NAME).collect(),
        scope: String::new(),
        start_ms: s.start_ms,
        duration_ms: 0.0,
        status: STATUSES[0],
        status_message: None,
        attributes: attributes(&known),
        links: s.links.into_iter().map(link).collect::<Option<_>>()?,
        events: vec![],
        in_progress: true,
        read_elsewhere: false,
        pid: s.pid,
    })
}

/// A trace or span id as spans carry it: lower-case hex of this length. All zeros means "no id".
fn id(text: &str, len: usize) -> Option<String> {
    let valid = text.len() == len && text.bytes().all(|b| b.is_ascii_hexdigit()) && text.bytes().any(|b| b != b'0');
    valid.then(|| text.to_ascii_lowercase())
}

fn any_value(v: serde_json::Value) -> AnyValue {
    use serde_json::Value as Json;
    let value = match v {
        Json::Null => None,
        Json::Bool(b) => Some(Value::BoolValue(b)),
        Json::Number(n) => n.as_i64().map(Value::IntValue).or(n.as_f64().map(Value::DoubleValue)),
        Json::String(s) => Some(Value::StringValue(s)),
        Json::Array(a) => Some(Value::ArrayValue(ArrayValue { values: a.into_iter().map(any_value).collect() })),
        Json::Object(o) => {
            let values = o.into_iter().map(|(key, v)| KeyValue { key, value: Some(any_value(v)), ..Default::default() }).collect();
            Some(Value::KvlistValue(KeyValueList { values }))
        }
    };
    AnyValue { value }
}

/// With the sub-millisecond part, which nanoseconds as one `f64` would lose.
fn millis(nanos: u64) -> f64 {
    (nanos / 1_000_000) as f64 + (nanos % 1_000_000) as f64 / 1e6
}

fn attributes(all: &[KeyValue]) -> Vec<(String, String)> {
    let mut kept: Vec<&KeyValue> = all.iter().collect();
    if kept.len() > MAX_ATTRS {
        kept.sort_by_cached_key(|kv| {
            // Then by the numbers in the name, none first: the model, the token counts and the answer
            // (`llm.output_messages.0.…`) matter more than a long history (`llm.input_messages.57.…`).
            let numbers: Vec<u32> = kv.key.split('.').filter_map(|part| part.parse().ok()).collect();
            (!KEEP_FIRST.iter().any(|p| kv.key.starts_with(p)), numbers)
        });
        kept.truncate(MAX_ATTRS);
    }
    kept.iter().map(|kv| (kv.key.clone(), cut(redact_attr(&kv.key, &text(kv.value.as_ref()))))).collect()
}

fn events(all: &[Event]) -> Vec<SpanEvent> {
    // The prompt comes first, and the answer or the error last.
    let half = MAX_EVENTS / 2;
    let (first, last) = if all.len() > MAX_EVENTS { (&all[..half], &all[all.len() - half..]) } else { (all, &[][..]) };
    let event = |e: &Event| SpanEvent { name: cut(redact(&e.name)), time_ms: millis(e.time_unix_nano), attributes: attributes(&e.attributes) };
    first.iter().chain(last).map(event).collect()
}

fn redact_attr(key: &str, value: &str) -> String {
    let key = key.to_ascii_lowercase();
    if COUNT_KEYS.iter().any(|k| key.contains(k)) && serde_json::from_str(value).is_ok_and(|v| has_no_text(&v)) {
        value.into()
    } else if is_secret_key(&key) || key.contains("cookie") {
        MASK.into()
    } else {
        redact(value)
    }
}

/// True for `1240`, or an object of counts such as `{"input_tokens": 1240, "details": null}`.
/// Only text can hold a secret.
fn has_no_text(v: &serde_json::Value) -> bool {
    match v {
        serde_json::Value::String(_) => false,
        serde_json::Value::Array(a) => a.iter().all(has_no_text),
        serde_json::Value::Object(o) => o.values().all(has_no_text),
        _ => true,
    }
}

/// Shortens a long text. Mask it first: half a connection string no longer looks like one.
fn cut(mut s: String) -> String {
    if s.len() > MAX_VALUE {
        s.truncate(s.floor_char_boundary(MAX_VALUE));
        s.push_str(CUT);
    }
    // Gives back what the full text took; `MAX_BYTES` doesn't see it.
    s.shrink_to_fit();
    s
}

fn text(v: Option<&AnyValue>) -> String {
    match v.and_then(|v| v.value.as_ref()) {
        Some(Value::StringValue(s)) => s.clone(),
        Some(Value::BoolValue(b)) => b.to_string(),
        Some(Value::IntValue(i)) => i.to_string(),
        Some(Value::DoubleValue(d)) => d.to_string(),
        Some(Value::BytesValue(b)) => hex(b),
        Some(Value::ArrayValue(a)) => format!("[{}]", a.values.iter().map(|v| text(Some(v))).collect::<Vec<_>>().join(", ")),
        Some(Value::KvlistValue(l)) => {
            format!("{{{}}}", l.values.iter().map(|kv| format!("{}: {}", kv.key, text(kv.value.as_ref()))).collect::<Vec<_>>().join(", "))
        }
        _ => String::new(),
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use flate2::{Compression, write::GzEncoder};
    use opentelemetry_proto::tonic::resource::v1::Resource;
    use opentelemetry_proto::tonic::trace::v1::{ResourceSpans, ScopeSpans, Span as PSpan, Status as PStatus, span};
    use std::collections::BTreeSet;
    use std::io::{Read, Write};

    const T1: &str = "5b8efff798038103d269b633813fc60c";
    const T2: &str = "0af7651916cd43dd8448eb211c80319c";
    const T3: &str = "4bf92f3577b34da6a3ce929d0e0e4736";
    const NS: u64 = 1_700_000_000_000_000_000;

    pub(crate) fn start(ports: &[u16]) -> (Arc<OtelState>, Option<u16>) {
        let state = Arc::new(OtelState::default());
        let listener = tauri::async_runtime::block_on(bind(&state, ports));
        if let Some(l) = listener {
            tauri::async_runtime::spawn(serve(l, state.clone()));
        }
        let port = state.status().port;
        (state, port)
    }

    fn post(port: u16, path: &str, headers: &[(&str, &str)], body: Vec<u8>) -> (u16, Vec<u8>) {
        tauri::async_runtime::block_on(async {
            let mut req = reqwest::Client::new().post(format!("http://127.0.0.1:{port}{path}")).body(body);
            for (k, v) in headers {
                req = req.header(*k, *v);
            }
            let res = req.send().await.unwrap();
            (res.status().as_u16(), res.bytes().await.unwrap().to_vec())
        })
    }

    fn unhex(s: &str) -> Vec<u8> {
        (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
    }

    fn kv(key: &str, v: &str) -> KeyValue {
        KeyValue { key: key.into(), value: Some(AnyValue { value: Some(Value::StringValue(v.into())) }), ..Default::default() }
    }

    #[allow(clippy::too_many_arguments)]
    fn pspan(trace: &str, id: &str, parent: &str, name: &str, kind: span::SpanKind, start_us: u64, dur_us: u64, attributes: Vec<KeyValue>) -> PSpan {
        PSpan {
            trace_id: unhex(trace),
            span_id: unhex(id),
            parent_span_id: unhex(parent),
            name: name.into(),
            kind: kind as i32,
            start_time_unix_nano: NS + start_us * 1000,
            end_time_unix_nano: NS + (start_us + dur_us) * 1000,
            attributes,
            ..Default::default()
        }
    }

    fn resource(service: Option<&str>, spans: Vec<PSpan>) -> ResourceSpans {
        let mut attributes = vec![kv("telemetry.sdk.language", "nodejs")];
        attributes.extend(service.map(|s| kv("service.name", s)));
        ResourceSpans {
            resource: Some(Resource { attributes, ..Default::default() }),
            scope_spans: vec![ScopeSpans { spans, ..Default::default() }],
            ..Default::default()
        }
    }

    /// web: server -> client + producer (T1); worker: consumer linked to the producer (T2); an unrelated trace (T3).
    fn sample() -> ExportTraceServiceRequest {
        use span::SpanKind::*;
        let server = pspan(T1, "1111111111111111", "", "POST /orders", Server, 0, 20_000, vec![kv("http.request.method", "POST")]);
        let client = pspan(
            T1,
            "2222222222222222",
            "1111111111111111",
            "SELECT orders",
            Client,
            1_500,
            5_250,
            vec![kv("db.connection_string", "postgres://app:devpass@db:5432/app"), kv("http.request.header.Authorization", "Bearer abc"), kv("db.user", "app")],
        );
        let producer = pspan(T1, "3333333333333333", "1111111111111111", "orders publish", Producer, 8_000, 1_000, vec![]);
        let mut consumer = pspan(T2, "4444444444444444", "", "orders process", Consumer, 9_500, 3_000, vec![]);
        consumer.links = vec![span::Link { trace_id: unhex(T1), span_id: unhex("3333333333333333"), ..Default::default() }];
        consumer.status = Some(PStatus { code: 2, message: "stock check failed".into() });
        let child = pspan(T2, "5555555555555555", "4444444444444444", "reserve", Internal, 10_000, 500, vec![]);
        let other = pspan(T3, "6666666666666666", "", "cron", Internal, 0, 1, vec![]);
        ExportTraceServiceRequest {
            resource_spans: vec![
                resource(Some("web"), vec![server, client, producer]),
                resource(Some("worker"), vec![consumer, child]),
                resource(None, vec![other]),
            ],
        }
    }

    fn names(spans: &[Span]) -> Vec<&str> {
        spans.iter().map(|s| s.name.as_str()).collect()
    }

    #[test]
    fn protobuf_spans_are_flattened_redacted_and_linked() {
        let (state, port) = start(&[0]);
        let (code, body) = post(port.unwrap(), "/v1/traces", &[("content-type", "application/x-protobuf")], sample().encode_to_vec());
        assert_eq!((code, body.len()), (200, 0));
        assert_eq!(state.status().spans, 6);

        let spans = state.spans_for(&[T1.to_uppercase()]);
        assert_eq!(names(&spans), ["POST /orders", "SELECT orders", "orders publish", "orders process", "reserve"]);
        let client = &spans[1];
        assert_eq!((client.trace_id.as_str(), client.span_id.as_str(), client.parent_span_id.as_deref()), (T1, "2222222222222222", Some("1111111111111111")));
        assert_eq!((client.kind, client.service.as_str(), client.status, client.status_message.as_deref()), ("client", "web", "unset", None));
        assert_eq!((client.start_ms, client.duration_ms), (1_700_000_000_001.5, 5.25));
        assert_eq!(
            client.attributes,
            [
                ("db.connection_string".to_string(), "postgres://••••@db:5432/app".to_string()),
                ("http.request.header.Authorization".to_string(), MASK.to_string()),
                ("db.user".to_string(), "app".to_string()),
            ]
        );
        assert_eq!((spans[0].kind, spans[0].parent_span_id.as_deref(), spans[2].kind), ("server", None, "producer"));
        let consumer = &spans[3];
        assert_eq!(
            (consumer.kind, consumer.service.as_str(), consumer.status, consumer.status_message.as_deref()),
            ("consumer", "worker", "error", Some("stock check failed"))
        );
        assert_eq!((consumer.links[0].trace_id.as_str(), consumer.links[0].span_id.as_str()), (T1, "3333333333333333"));

        // The other direction: the consumer's trace pulls in the producer's.
        assert_eq!(names(&state.spans_for(&[T2.into()])), names(&spans));
        let other = state.spans_for(&[T3.into()]);
        assert_eq!((names(&other), other[0].service.as_str()), (vec!["cron"], "unknown"));
        assert!(state.spans_for(&["ffffffffffffffffffffffffffffffff".into()]).is_empty());

        let json = serde_json::to_value(&spans[3]).unwrap();
        assert_eq!(json["startMs"], 1_700_000_000_009.5);
        assert_eq!(json["links"][0]["spanId"], "3333333333333333");
        assert_eq!(serde_json::to_value(state.status()).unwrap(), serde_json::json!({ "port": port, "fallback": false, "error": null, "spans": 6 }));
    }

    #[test]
    fn otlp_json_and_gzip() {
        // Shaped like @opentelemetry/exporter-trace-otlp-http output: hex ids, string nanos, int enums.
        let body = r#"{"resourceSpans":[{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"web"}},{"key":"host.name","value":{"stringValue":"mbp"}}],"droppedAttributesCount":0},
            "scopeSpans":[{"scope":{"name":"@opentelemetry/instrumentation-http","version":"0.57.0"},"spans":[
              {"traceId":"5B8EFFF798038103D269B633813FC60C","spanId":"eee19b7ec3c1b174","parentSpanId":"","traceState":"","name":"GET /api/users","kind":2,
               "startTimeUnixNano":"1729958400123456789","endTimeUnixNano":"1729958400173456789",
               "attributes":[{"key":"http.response.status_code","value":{"intValue":200}},{"key":"http.request.body.size","value":{"intValue":"512"}},
                 {"key":"url.full","value":{"stringValue":"http://localhost:3000/api/users?token=abc&page=2"}},{"key":"http.request.header.cookie","value":{"arrayValue":{"values":[{"stringValue":"sid=1"}]}}},
                 {"key":"retry","value":{"boolValue":false}},{"key":"ratio","value":{"doubleValue":0.5}}],
               "droppedAttributesCount":0,"events":[{"timeUnixNano":"1729958400133456789","name":"handled","attributes":[],"droppedAttributesCount":0}],"droppedEventsCount":0,
               "status":{"code":1},"links":[],"droppedLinksCount":0,"flags":257},
              {"traceId":"5b8efff798038103d269b633813fc60c","spanId":"aaaaaaaaaaaaaaaa","parentSpanId":"eee19b7ec3c1b174","name":"db","kind":3,"startTimeUnixNano":1729958400130000000,"endTimeUnixNano":1729958400140000000,"status":{}}
            ]}]}]}"#;
        let (state, port) = start(&[0]);
        let port = port.unwrap();
        assert_eq!(post(port, "/v1/traces", &[("content-type", "application/json")], body.into()), (200, b"{}".to_vec()));
        let spans = state.spans_for(&[T1.into()]);
        assert_eq!(names(&spans), ["GET /api/users", "db"]);
        let s = &spans[0];
        assert_eq!(
            (s.trace_id.as_str(), s.span_id.as_str(), s.parent_span_id.as_deref(), s.kind, s.status, s.service.as_str()),
            (T1, "eee19b7ec3c1b174", None, "server", "ok", "web")
        );
        assert_eq!((s.start_ms, s.duration_ms), (1_729_958_400_123.456_8, 50.0));
        assert_eq!(serde_json::to_value(s).unwrap()["scope"], "@opentelemetry/instrumentation-http");
        assert_eq!(s.events.iter().map(|e| (e.name.as_str(), e.time_ms)).collect::<Vec<_>>(), [("handled", 1_729_958_400_133.456_8)]);
        let attrs: Vec<(&str, &str)> = s.attributes.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
        assert_eq!(
            attrs,
            [
                ("http.response.status_code", "200"),
                ("http.request.body.size", "512"),
                ("url.full", "http://localhost:3000/api/users?token=••••••&page=2"),
                ("http.request.header.cookie", MASK),
                ("retry", "false"),
                ("ratio", "0.5"),
            ]
        );
        assert_eq!(
            (spans[1].kind, spans[1].parent_span_id.as_deref(), spans[1].status, spans[1].duration_ms),
            ("client", Some("eee19b7ec3c1b174"), "unset", 10.0)
        );

        let mut gz = GzEncoder::new(Vec::new(), Compression::default());
        gz.write_all(&sample().encode_to_vec()).unwrap();
        let headers = [("content-type", "application/x-protobuf"), ("content-encoding", "gzip")];
        assert_eq!(post(port, "/v1/traces", &headers, gz.finish().unwrap()).0, 200);
        assert_eq!(state.status().spans, 8);
        assert_eq!(post(port, "/v1/traces", &headers, b"not gzip".to_vec()).0, 400);
    }

    /// AI SDK 3 and 4 count tokens as NaN when the provider doesn't say.
    #[test]
    fn a_number_json_cannot_write_does_not_cost_the_request() {
        let received = |value: &str| {
            let attributes = serde_json::json!([
                { "key": "ai.usage.promptTokens", "value": { "doubleValue": value } },
                { "key": "ratios", "value": { "arrayValue": { "values": [{ "doubleValue": value }, { "doubleValue": 0.5 }] } } },
                { "key": "ai.model.id", "value": { "stringValue": "gpt-4o" } },
            ]);
            let one = serde_json::json!({ "traceId": T1, "spanId": "eee19b7ec3c1b174", "name": "ai.streamText.doStream", "attributes": attributes });
            let body = serde_json::json!({ "resourceSpans": [{ "scopeSpans": [{ "spans": [one] }] }] }).to_string();
            decode(body.as_bytes(), true, false).unwrap().remove(0).attributes
        };
        for value in ["NaN", "-Infinity"] {
            let wanted = [("ai.usage.promptTokens", MASK.into()), ("ratios", format!("[{value}, 0.5]")), ("ai.model.id", "gpt-4o".into())];
            assert_eq!(received(value), wanted.map(|(k, v)| (k.to_string(), v)));
        }
    }

    #[test]
    fn rejects_bad_requests_and_drops_other_signals() {
        let (state, port) = start(&[0]);
        let port = port.unwrap();
        assert_eq!(post(port, "/v1/traces", &[("content-type", "application/x-protobuf")], vec![0xff, 0xff, 0xff]).0, 400);
        assert_eq!(post(port, "/v1/traces", &[("content-type", "application/json")], b"{\"resourceSpans\":5}".to_vec()).0, 400);
        assert_eq!(post(port, "/v1/metrics", &[("content-type", "application/x-protobuf")], vec![1, 2, 3]), (200, vec![]));
        assert_eq!(post(port, "/v1/logs", &[("content-type", "application/json")], b"{}".to_vec()), (200, b"{}".to_vec()));
        assert_eq!(post(port, "/v1/spans", &[], vec![]).0, 404);
        // What a web page could send to localhost: a "simple" text/plain POST, or anything with an Origin.
        assert_eq!(post(port, "/v1/traces", &[("content-type", "text/plain")], vec![]).0, 415);
        assert_eq!(post(port, "/v1/traces", &[("content-type", "application/x-protobuf"), ("origin", "https://evil.example")], vec![]).0, 403);
        assert_eq!(state.status().spans, 0);

        // Declared length over the limit is refused before the body is read.
        let mut s = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
        write!(s, "POST /v1/traces HTTP/1.1\r\nHost: x\r\nContent-Type: application/x-protobuf\r\nContent-Length: {}\r\n\r\n", MAX_BODY + 1).unwrap();
        let mut head = [0; 12];
        s.read_exact(&mut head).unwrap();
        assert_eq!(&head, b"HTTP/1.1 413");
    }

    #[test]
    fn traces_that_take_long_keep_nothing_else_waiting() {
        let (state, port) = start(&[0]);
        let request = |path: &str, body: &[u8]| {
            let mut s = std::net::TcpStream::connect(("127.0.0.1", port.unwrap())).unwrap();
            s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
            write!(s, "POST {path} HTTP/1.1\r\nHost: x\r\nContent-Type: application/x-protobuf\r\nContent-Length: {}\r\n\r\n", body.len()).unwrap();
            s.write_all(body).unwrap();
            s
        };
        let answer = |mut s: std::net::TcpStream| {
            let mut head = [0; 12];
            s.read_exact(&mut head).map(|()| String::from_utf8_lossy(&head).into_owned())
        };
        let held = state.hold();
        // More than the runtime has threads.
        let traces = sample().encode_to_vec();
        let slow: Vec<_> = (0..2 * std::thread::available_parallelism().unwrap().get()).map(|_| request("/v1/traces", &traces)).collect();
        std::thread::sleep(Duration::from_millis(200));
        let other = answer(request("/v1/metrics", &[]));
        drop(held);
        assert_eq!(other.unwrap(), "HTTP/1.1 200");
        for s in slow {
            assert_eq!(answer(s).unwrap(), "HTTP/1.1 200");
        }
        assert_eq!(state.status().spans, 6);
    }

    #[test]
    fn falls_back_when_the_port_is_taken() {
        let taken = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let busy = taken.local_addr().unwrap().port();
        let (state, port) = start(&[busy, 0]);
        let status = state.status();
        assert!(port.is_some_and(|p| p != busy) && status.fallback && status.error.is_none(), "{status:?}");

        let (state, port) = start(&[busy]);
        let error = state.status().error.unwrap_or_default();
        assert!(port.is_none() && error.contains(&format!("127.0.0.1:{busy}")), "{error}");
    }

    #[test]
    fn a_collector_on_every_address_keeps_its_port() {
        // macOS would let the receiver share its port, and get what is meant for the collector.
        let collector = std::net::TcpListener::bind("0.0.0.0:0").unwrap();
        let busy = collector.local_addr().unwrap().port();
        let (state, port) = start(&[busy, 0]);
        assert!(port.is_some_and(|p| p != busy) && state.status().fallback, "{:?}", state.status());
    }

    #[test]
    fn takes_the_port_back_while_old_connections_are_still_closing() {
        // As when Auxin is opened again soon, and a service of `auxin run` was sending to the one before.
        let (_before, port) = tauri::async_runtime::block_on(async {
            let listener = bind(&OtelState::default(), &[0]).await.unwrap();
            let address = listener.local_addr().unwrap();
            let client = tokio::net::TcpStream::connect(address).await.unwrap();
            // The server's end closes first, which keeps the address busy for up to a minute.
            drop(listener.accept().await.unwrap());
            (client, address.port())
        });
        let (state, taken) = start(&[port, 0]);
        assert_eq!((taken, state.status().fallback), (Some(port), false));
    }

    fn tid(n: usize) -> String {
        format!("{n:032x}")
    }

    /// A span of trace `trace` that links to the traces `links`.
    fn linked(trace: usize, links: &[usize]) -> Span {
        Span {
            trace_id: tid(trace),
            span_id: "0000000000000001".into(),
            parent_span_id: None,
            name: String::new(),
            kind: "internal",
            service: "s".into(),
            scope: String::new(),
            start_ms: trace as f64,
            duration_ms: 0.0,
            status: "unset",
            status_message: None,
            attributes: vec![],
            links: links.iter().map(|&l| Link { trace_id: tid(l), span_id: "0000000000000001".into() }).collect(),
            events: vec![],
            in_progress: false,
            read_elsewhere: false,
            pid: None,
        }
    }

    /// The span `id` of trace `trace`, with links to other spans by their trace and id.
    fn step(trace: usize, id: usize, start_ms: f64, links: &[(usize, usize)]) -> Span {
        Span {
            span_id: format!("{id:016x}"),
            start_ms,
            links: links.iter().map(|&(t, s)| Link { trace_id: tid(t), span_id: format!("{s:016x}") }).collect(),
            ..linked(trace, &[])
        }
    }

    /// The traces asking for `trace` returns, one entry per span.
    fn traces_for(state: &OtelState, trace: usize) -> Vec<usize> {
        state.spans_for(&[tid(trace)]).iter().map(|s| usize::from_str_radix(&s.trace_id, 16).unwrap()).collect()
    }

    #[test]
    fn store_evicts_oldest_traces() {
        let state = OtelState::default();
        // 5,001 traces of 10 spans: the first one received has to go.
        for t in 0..=MAX_SPANS / 10 {
            state.insert((0..10).map(|_| linked(t, &[])).collect());
        }
        assert_eq!(state.status().spans, MAX_SPANS);
        assert!(state.spans_for(&[tid(0)]).is_empty());
        assert_eq!(state.spans_for(&[tid(1)]).len(), 10);
    }

    #[test]
    fn follows_a_chain_of_queues() {
        let state = OtelState::default();
        // The last worker's spans arrive first, as they can when each service exports on its own timer.
        state.insert(vec![linked(3, &[2]), linked(4, &[])]);
        state.insert(vec![linked(2, &[1])]);
        state.insert(vec![linked(1, &[])]);
        assert_eq!(traces_for(&state, 1), [1, 2, 3]);
        // Backward is one level only: trace 3 brings the one it links to, not that one's sender.
        assert_eq!(traces_for(&state, 3), [2, 3]);
        assert_eq!(traces_for(&state, 2), [1, 2, 3]);
    }

    #[test]
    fn work_shows_before_the_request_that_led_to_it_has_arrived() {
        let state = OtelState::default();
        state.insert(vec![linked(2, &[1]), linked(3, &[2])]);
        assert_eq!(traces_for(&state, 1), [2, 3]);
    }

    #[test]
    fn a_batch_reader_does_not_pull_in_other_requests() {
        let state = OtelState::default();
        // Trace 9 read messages from requests 1 and 2 at once, and its own message went to 10.
        state.insert(vec![linked(1, &[]), linked(2, &[]), linked(9, &[1, 2]), linked(10, &[9]), linked(11, &[2])]);
        assert_eq!(traces_for(&state, 1), [1, 9, 10]);
        // Asking for the batch itself shows both senders, but not what else they caused.
        assert_eq!(traces_for(&state, 9), [1, 2, 9, 10]);
    }

    #[test]
    fn link_cycles_end() {
        let state = OtelState::default();
        state.insert(vec![linked(1, &[2, 1]), linked(2, &[1])]);
        assert_eq!(traces_for(&state, 1), [1, 2]);
        assert_eq!(state.spans_for(&[tid(1), tid(2), tid(1)]).len(), 2);
    }

    #[test]
    fn following_links_has_limits() {
        let state = OtelState::default();
        state.insert((1..=20).map(|t| linked(t, &[t - 1])).collect());
        assert_eq!(traces_for(&state, 1), (1..=1 + MAX_LEVELS).collect::<Vec<_>>());

        // One request that fans out to more traces than are shown: the first ones, and the same ones each
        // time, or a step that is read repeatedly would seem to change.
        let state = OtelState::default();
        state.insert(vec![linked(1, &[])]);
        for t in 2..=MAX_TRACES + 50 {
            state.insert(vec![linked(t, &[1])]);
        }
        let first: Vec<usize> = (1..=MAX_TRACES).collect();
        assert_eq!(traces_for(&state, 1), first);
        state.insert((1000..2000).map(|t| linked(t, &[1])).collect());
        assert_eq!(traces_for(&state, 1), first);
    }

    #[test]
    fn a_message_counts_as_read_when_its_reader_is_left_out() {
        let at = |trace: usize, id: usize, links: &[(usize, usize)]| Span {
            span_id: format!("{id:016x}"),
            links: links.iter().map(|&(t, s)| Link { trace_id: tid(t), span_id: format!("{s:016x}") }).collect(),
            ..linked(trace, &[])
        };
        // The spans whose message was read by a trace that isn't there.
        let read_elsewhere = |state: &OtelState, trace: usize| -> Vec<(usize, usize)> {
            let number = |hex: &str| usize::from_str_radix(hex, 16).unwrap();
            let sent = serde_json::to_value(state.spans_for(&[tid(trace)])).unwrap();
            let marked = sent.as_array().unwrap().iter().filter(|s| s.get("readElsewhere").is_some_and(|r| r == true));
            marked.map(|s| (number(s["traceId"].as_str().unwrap()), number(s["spanId"].as_str().unwrap()))).collect()
        };
        // Request 1 sends three messages. 2 reads the first one, and later 3 the second one.
        let state = OtelState::default();
        state.insert_new(vec![at(2, 1, &[(1, 1)]), at(1, 1, &[]), at(1, 2, &[]), at(1, 3, &[])]);
        assert!(read_elsewhere(&state, 1).is_empty() && read_elsewhere(&state, 2).is_empty());
        let before = state.revision(&[tid(2)]);
        state.insert_new(vec![Span { in_progress: true, ..at(3, 1, &[]) }]);
        assert_eq!(state.revision(&[tid(2)]), before);
        // Also when only its end says so.
        state.insert_new(vec![at(3, 1, &[(1, 2)])]);
        assert_eq!((read_elsewhere(&state, 1), read_elsewhere(&state, 2)), (vec![], vec![(1, 2)]));
        assert_ne!(state.revision(&[tid(2)]), before, "there is something new to read");
        let before = state.revision(&[tid(2)]);
        state.insert_new(vec![at(4, 1, &[(1, 3), (99, 1)])]);
        assert_eq!(read_elsewhere(&state, 2), [(1, 2), (1, 3)]);
        assert_ne!(state.revision(&[tid(2)]), before);
        assert_eq!(state.0.lock().unwrap().changes.last.len(), 4, "only of stored traces");

        // More jobs than are shown, and all of them are done.
        let state = OtelState::default();
        state.insert_new((1..=300).map(|i| at(1, i, &[])).chain((1..=300).map(|i| at(1 + i, 1, &[(1, i)]))).collect());
        let shown: HashSet<usize> = traces_for(&state, 1).into_iter().filter(|&t| t > 1).map(|t| t - 1).collect();
        let elsewhere: HashSet<usize> = read_elsewhere(&state, 1).into_iter().map(|(_, id)| id).collect();
        assert_eq!((shown.len(), elsewhere.len()), (MAX_TRACES - 1, 300 - (MAX_TRACES - 1)));
        assert!(shown.is_disjoint(&elsewhere));

        // Two requests that one worker answers. What it told the other one isn't unread.
        let state = OtelState::default();
        let request = |id: usize| [at(id, 1, &[]), Span { start_ms: 50.0, ..at(id, 2, &[(3, id + 10)]) }];
        let worker = [at(3, 1, &[(1, 1), (2, 1)]), Span { start_ms: 40.0, ..at(3, 11, &[]) }, Span { start_ms: 41.0, ..at(3, 12, &[]) }];
        state.insert_new([&request(1)[..], &request(2), &worker].concat());
        assert_eq!((read_elsewhere(&state, 1), read_elsewhere(&state, 2)), (vec![(3, 12)], vec![(3, 11)]));
    }

    #[test]
    fn evicted_traces_leave_no_links() {
        let state = OtelState::default();
        // 1 and 2 link to each other, 2 also to a trace that never arrives, and 3 (which stays) to 1.
        state.insert(vec![linked(1, &[2]), linked(2, &[1, 99]), linked(3, &[1, 2])]);
        state.insert((0..MAX_SPANS - 1).map(|_| linked(4, &[3])).collect());
        assert_eq!(state.status().spans, MAX_SPANS);
        {
            let g = state.0.lock().unwrap();
            let left: Vec<_> = g.linked_from.iter().flat_map(|(to, from)| from.iter().map(move |f| (to.clone(), f.clone()))).collect();
            assert_eq!(left, [(tid(3), tid(4))]);
            assert_eq!(g.linked_from.len(), 1, "no empty sets are left behind");
        }
        assert!(state.spans_for(&[tid(1)]).is_empty());
        assert_eq!(state.spans_for(&[tid(3)]).len(), MAX_SPANS);
    }

    /// What opening `s` in the list shows.
    fn opened(state: &OtelState, s: &TraceSummary) -> Vec<usize> {
        traces_for(state, usize::from_str_radix(&s.trace_id, 16).unwrap())
    }

    fn listed(state: &OtelState, limit: usize) -> Vec<usize> {
        state.recent(limit).iter().map(|s| usize::from_str_radix(&s.trace_id, 16).unwrap()).collect()
    }

    #[test]
    fn recent_traces_come_newest_first() {
        let state = OtelState::default();
        assert!(state.recent(10).is_empty());
        // Services send on their own timers, so a trace that began earlier can arrive later.
        state.insert(vec![linked(2, &[]), linked(3, &[]), linked(1, &[])]);
        assert_eq!(listed(&state, 10), [3, 2, 1]);

        // The limit keeps the last ones received.
        let state = OtelState::default();
        for t in 1..=5 {
            state.insert(vec![linked(t, &[])]);
        }
        assert_eq!(listed(&state, 2), [5, 4]);
        assert!(state.recent(0).is_empty());
    }

    #[test]
    fn a_recent_trace_is_summed_up_with_the_work_it_led_to() {
        let state = OtelState::default();
        state.insert(flatten(sample()));
        let recent = state.recent(10);
        assert_eq!(recent.len(), 2, "the worker's trace belongs to the request's: {recent:?}");
        let request = recent.iter().find(|t| t.trace_id == T1).unwrap();
        // The worker failed, and that is said here because its trace isn't listed.
        let expected = serde_json::json!({
            "traceId": T1, "rootName": "POST /orders", "service": "web", "startMs": NS as f64 / 1e6, "durationMs": 20.0, "spans": 5, "running": 0,
            "error": true, "revision": state.revision(&[T1.into()])
        });
        assert_eq!(serde_json::to_value(request).unwrap(), expected);
        let cron = recent.iter().find(|t| t.trace_id == T3).unwrap();
        assert_eq!((cron.root_name.as_str(), cron.service.as_str(), cron.spans, cron.error), ("cron", "unknown", 1, false));

        // Work that goes on after the response counts too, but not time a worker spent waiting for a message
        // before the request was made.
        let state = OtelState::default();
        state.insert(vec![Span { duration_ms: 10.0, ..linked(100, &[]) }, Span { start_ms: 40.0, duration_ms: 90.0, ..linked(200, &[100]) }]);
        let recent = state.recent(10);
        assert_eq!((recent.len(), recent[0].start_ms, recent[0].duration_ms), (1, 100.0, 30.0));
    }

    #[test]
    fn a_recent_trace_says_how_much_of_its_work_is_still_open() {
        let state = OtelState::default();
        let job = |id: &str, in_progress: bool| Span { span_id: id.into(), in_progress, ..linked(2, &[1]) };
        state.insert_new(vec![Span { duration_ms: 50.0, ..linked(1, &[]) }, job("a", true), job("b", true)]);
        let running = || (state.recent(10)[0].running, state.trace(&tid(1)).unwrap().summary.running);
        assert_eq!(running(), (2, 2), "its worker's, too");
        // An end that changes nothing else about the line.
        state.insert_new(vec![job("a", false)]);
        assert_eq!(running(), (1, 1));
        state.insert_new(vec![job("b", false)]);
        assert_eq!((running(), state.recent(10)[0].spans), ((0, 0), 3));
    }

    #[test]
    fn linked_traces_are_not_listed_twice() {
        // The worker's spans arrive before its request's; until those come, it is all there is to show.
        let state = OtelState::default();
        state.insert(vec![linked(3, &[2]), linked(2, &[1])]);
        assert_eq!(listed(&state, 10), [2]);
        state.insert(vec![linked(1, &[])]);
        assert_eq!(listed(&state, 10), [1]);

        // 9 read messages from requests 1 and 2 at once, so it shows under both.
        let state = OtelState::default();
        state.insert(vec![linked(1, &[]), linked(2, &[]), linked(9, &[1, 2])]);
        assert_eq!(listed(&state, 10), [2, 1]);
        // A trace that is left out doesn't use up the limit.
        assert_eq!(listed(&state, 1).len(), 1);

        // A request that also reads the reply: they link to each other, in whichever order they came.
        for spans in [vec![linked(1, &[2]), linked(2, &[1])], vec![linked(2, &[1]), linked(1, &[2])]] {
            let state = OtelState::default();
            state.insert(spans);
            state.insert(vec![linked(3, &[2])]);
            assert_eq!(listed(&state, 10), [1]);
        }
    }

    #[test]
    fn a_request_that_led_to_too_many_traces_is_listed_once() {
        let state = OtelState::default();
        for t in 1..=MAX_TRACES + 50 {
            state.insert(vec![linked(t, &[1])]);
        }
        assert_eq!(listed(&state, 10), [1]);
    }

    #[test]
    fn a_failure_shows_however_many_traces_a_request_led_to() {
        let state = OtelState::default();
        // A script queued 300 messages, and the last one failed.
        state.insert((1..=300).map(|t| linked(t, &[1])).collect());
        state.insert(vec![Span { status: "error", ..linked(301, &[1]) }]);
        let recent = state.recent(100);
        assert_eq!(recent.len(), 1);
        assert_eq!((recent[0].spans, recent[0].duration_ms, recent[0].error), (301, 300.0, true));
        let shown = opened(&state, &recent[0]);
        assert_eq!((shown.len(), shown[0], shown[MAX_TRACES - 1]), (MAX_TRACES, 1, 301));

        // Also when it is not the message itself that failed, but what one of them led to.
        state.insert(vec![Span { status: "error", ..linked(302, &[250]) }]);
        let shown = opened(&state, &state.recent(100)[0]);
        assert_eq!((shown.len(), &shown[MAX_TRACES - 2..]), (MAX_TRACES, &[301, 302][..]));
    }

    #[test]
    fn a_worker_whose_sender_was_dropped_and_came_again_is_listed() {
        let state = OtelState::default();
        state.insert(vec![linked(1, &[]), linked(1, &[]), linked(2, &[1])]);
        state.insert((0..MAX_SPANS - 2).map(|_| linked(3, &[])).collect());
        assert!(state.spans_for(&[tid(1)]).is_empty());
        // Another span of the sender comes in late: opening it no longer finds the worker.
        state.insert(vec![linked(1, &[])]);
        assert_eq!(traces_for(&state, 1), [1]);
        assert_eq!(listed(&state, 10), [3, 2, 1]);
    }

    #[test]
    fn a_request_that_reads_its_reply_is_listed_and_not_its_worker() {
        // The worker was already waiting for a message when the request was made.
        let request = Span { kind: "server", start_ms: 100.0, ..linked(1, &[2]) };
        let worker = Span { kind: "consumer", start_ms: 40.0, ..linked(2, &[1]) };
        let next = Span { kind: "consumer", start_ms: 30.0, ..linked(3, &[2]) };
        for spans in [[&request, &worker, &next], [&next, &worker, &request], [&worker, &next, &request]] {
            let state = OtelState::default();
            state.insert(spans.into_iter().cloned().collect());
            assert_eq!(listed(&state, 10), [1]);
        }

        // The worker asks another one and reads its reply, which arrives before the span that links to the request.
        let state = OtelState::default();
        let helper = Span { kind: "consumer", start_ms: 20.0, ..linked(3, &[2]) };
        state.insert(vec![Span { links: vec![], ..request }, linked(2, &[3]), worker, helper]);
        assert_eq!(listed(&state, 10), [1]);
    }

    /// The lines of the list for these three spans, in every order they can arrive in.
    fn listed_in_any_order(spans: [Span; 3]) -> HashSet<Vec<usize>> {
        let orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
        let list = |order: [usize; 3]| {
            let state = OtelState::default();
            for i in order {
                state.insert(vec![spans[i].clone()]);
            }
            listed(&state, 10)
        };
        orders.map(list).into()
    }

    #[test]
    fn a_request_that_reads_several_replies_is_listed_whatever_comes_first() {
        let request = |links: &[usize]| Span { kind: "server", start_ms: 100.0, ..linked(1, links) };
        let worker = |id: usize, links: &[usize]| Span { kind: "consumer", start_ms: 50.0 - id as f64, ..linked(id, links) };
        // Its worker asks another one, and both reply to the request.
        assert_eq!(listed_in_any_order([request(&[2, 3]), worker(2, &[1]), worker(3, &[2])]), HashSet::from([vec![1]]));
        // What reads a message of theirs isn't part of that, however early it began and whatever it is.
        let later = Span { start_ms: 1.0, ..linked(3, &[2]) };
        assert_eq!(listed_in_any_order([request(&[2]), worker(2, &[1]), later]), HashSet::from([vec![1]]));
    }

    #[test]
    fn requests_that_one_worker_read_together_are_told_apart_when_one_reads_the_reply() {
        let request = |id: usize, links: &[usize]| Span { kind: "server", ..linked(id, links) };
        let batch = Span { kind: "consumer", start_ms: 0.0, ..linked(3, &[1, 2]) };
        let spans = [request(1, &[3]), request(2, &[]), batch];
        assert_eq!(listed_in_any_order(spans.clone()), HashSet::from([vec![2, 1]]));

        let state = OtelState::default();
        state.insert(spans.into());
        state.insert(vec![Span { status: "error", ..linked(1, &[]) }]);
        // The first one's work and its failure are its own.
        assert_eq!(state.recent(10).iter().map(|t| (t.spans, t.error)).collect::<Vec<_>>(), [(2, false), (3, true)]);
        assert_eq!((traces_for(&state, 2), traces_for(&state, 1)), (vec![3, 2], vec![3, 1, 1]));
    }

    #[test]
    fn requests_that_one_worker_read_together_are_told_apart_when_both_read_the_reply() {
        let request = |id: usize| Span { kind: "server", ..linked(id, &[3]) };
        // Whether the worker's trace begins with reading the messages, or with a loop that was there before.
        for kind in ["consumer", "internal", "client"] {
            let batch = Span { kind, start_ms: 0.0, ..linked(3, &[1, 2]) };
            let spans = [request(1), Span { status: "error", ..request(2) }, batch];
            assert_eq!(listed_in_any_order(spans.clone()), HashSet::from([vec![2, 1]]), "{kind}");

            let state = OtelState::default();
            state.insert(spans.into());
            assert_eq!(state.recent(10).iter().map(|t| (t.spans, t.error)).collect::<Vec<_>>(), [(2, true), (2, false)], "{kind}");
            assert_eq!((traces_for(&state, 1), traces_for(&state, 2)), (vec![3, 1], vec![3, 2]), "{kind}");
        }
    }

    #[test]
    fn requests_whose_jobs_one_worker_read_together_are_told_apart() {
        // Requests 1 and 2 each queue a job, 11 and 12. Both hand on to worker 3, which reads the two messages in one go
        // and answers both requests. Request 1 fails.
        let asks = |id: usize| Span { kind: "server", ..step(id, 1, 100.0 + id as f64, &[]) };
        let hands_on = |id: usize| [step(id, 1, 105.0, &[(id - 10, 1)]), step(id, 2, 100.0 + id as f64, &[])];
        let worker = [step(3, 1, 120.0, &[(11, 2), (12, 2)]), step(3, 2, 125.0, &[]), step(3, 3, 126.0, &[])];
        let hears = [Span { status: "error", ..step(1, 2, 130.0, &[(3, 2)]) }, step(2, 2, 130.0, &[(3, 3)])];
        let state = OtelState::default();
        state.insert([&[asks(1), asks(2)][..], &hands_on(11), &hands_on(12), &worker, &hears].concat());
        assert_eq!([1, 2].map(|t| BTreeSet::from_iter(traces_for(&state, t))), [[1, 3, 11], [2, 3, 12]].map(BTreeSet::from));
        let lines: Vec<_> = state.recent(10).into_iter().map(|t| (t.trace_id, t.spans, t.error)).collect();
        assert_eq!(lines, [(tid(2), 7, false), (tid(1), 7, true)]);
    }

    #[test]
    fn a_worker_that_was_there_before_the_request_keeps_what_it_led_to() {
        // Its trace needn't begin with the message: it can be a loop around all jobs, or a long poll told as a call.
        for kind in ["internal", "client", "server", "consumer"] {
            let request = Span { kind: "server", start_ms: 100.0, ..linked(1, &[2]) };
            let worker = Span { kind, start_ms: 50.0, ..linked(2, &[1]) };
            let mailer = Span { kind: "consumer", start_ms: 120.0, ..linked(3, &[2]) };
            let state = OtelState::default();
            state.insert(vec![request, worker, mailer]);
            assert_eq!(traces_for(&state, 1), [2, 1, 3], "{kind}");
        }
    }

    #[test]
    fn who_asked_shows_in_when_the_messages_were_sent() {
        // Services that run all their life in one trace, and scripts: none of them says by its kind what it is.
        // Script 1 asks worker 2, which asks worker 3, gets its answer and replies. Worker 3 also has work for 4. The script
        // read something else as well, in a trace that is no longer kept.
        let script = [step(1, 1, 100.0, &[]), step(1, 2, 101.0, &[]), step(1, 3, 110.0, &[(2, 4), (99, 1)])];
        let worker = [step(2, 1, 50.0, &[]), step(2, 2, 102.0, &[(1, 2)]), step(2, 3, 103.0, &[]), step(2, 4, 109.0, &[]), step(2, 5, 108.0, &[(3, 3)])];
        let helper = [step(3, 1, 40.0, &[]), step(3, 2, 104.0, &[(2, 3)]), step(3, 3, 107.0, &[]), step(3, 4, 106.0, &[])];
        let mailer = [step(4, 1, 111.0, &[(3, 4)])];
        let state = OtelState::default();
        state.insert([&worker[..], &helper, &mailer, &script].concat());
        assert_eq!(listed(&state, 10), [1]);
        assert_eq!(HashSet::from_iter(traces_for(&state, 1)), HashSet::from([1, 2, 3, 4]));

        // Script 5 asks the same worker later. Neither has a part in the other's work.
        state.insert(vec![step(5, 1, 200.0, &[]), step(2, 6, 201.0, &[(5, 1)]), step(2, 7, 202.0, &[]), step(5, 2, 203.0, &[(2, 7)])]);
        assert_eq!(listed(&state, 10), [5, 1]);
        assert_eq!(HashSet::from_iter(traces_for(&state, 1)), HashSet::from([1, 2, 3, 4]));
        assert_eq!(HashSet::from_iter(traces_for(&state, 5)), HashSet::from([5, 2, 3, 4]));
    }

    #[test]
    fn a_worker_that_asked_somebody_before_the_request_came_is_part_of_it() {
        // Worker 1 lives in one trace. It asks helper 2 and reads the answer. Then 3 asks it something, and reads its reply.
        let worker = [step(1, 1, 10.0, &[]), step(1, 2, 20.0, &[]), step(1, 3, 40.0, &[(2, 2)]), step(1, 4, 101.0, &[(3, 2)])];
        let reply = [Span { status: "error", ..step(1, 5, 103.0, &[]) }];
        let helper = [step(2, 1, 21.0, &[(1, 2)]), step(2, 2, 30.0, &[])];
        // A request, or a job that no call began.
        for kind in ["server", "internal"] {
            let asks = [Span { kind, ..step(3, 1, 99.0, &[]) }, step(3, 2, 100.0, &[]), step(3, 3, 105.0, &[(1, 5)])];
            let state = OtelState::default();
            state.insert([&worker[..], &reply, &helper, &asks].concat());
            assert_eq!(HashSet::from_iter(traces_for(&state, 3)), HashSet::from([1, 2, 3]), "{kind}");
            let lines: Vec<_> = state.recent(10).into_iter().map(|t| (t.trace_id, t.spans, t.error)).collect();
            assert_eq!(lines, [(tid(3), 10, true)], "{kind}");
            assert_eq!([1, 2].map(|t| state.trace(&tid(t)).unwrap().line), [tid(3), tid(3)], "{kind}");

            // Another one that asks it doesn't get to see any of this one.
            state.insert(vec![Span { kind, ..step(4, 1, 200.0, &[]) }, step(1, 6, 201.0, &[(4, 1)]), step(1, 7, 202.0, &[]), step(4, 2, 203.0, &[(1, 7)])]);
            assert_eq!(listed(&state, 10), [4, 3], "{kind}");
            assert_eq!([3, 4].map(|t| HashSet::from_iter(traces_for(&state, t))), [HashSet::from([1, 2, 3]), HashSet::from([1, 2, 4])], "{kind}");
        }
    }

    #[test]
    fn who_reads_a_reply_doesnt_show_to_others_that_ask_the_same_service() {
        // Worker 1 lives in one trace. It asks helper 2 when it starts, and reads the answer. Request 3 asks it, and it fails.
        let state = OtelState::default();
        state.insert(vec![step(1, 1, 10.0, &[]), step(1, 2, 20.0, &[]), step(2, 1, 21.0, &[(1, 2)]), step(2, 2, 30.0, &[]), step(1, 3, 40.0, &[(2, 2)])]);
        let failed = Span { status: "error", ..step(1, 5, 103.0, &[]) };
        state.insert(vec![step(3, 1, 100.0, &[]), step(1, 4, 101.0, &[(3, 1)]), failed, step(3, 2, 105.0, &[(1, 5)])]);
        // Request 4 asks only the helper.
        state.insert(vec![step(4, 1, 200.0, &[]), step(2, 3, 201.0, &[(4, 1)]), step(2, 4, 202.0, &[]), step(4, 2, 203.0, &[(2, 4)])]);
        assert_eq!([3, 4].map(|t| HashSet::from_iter(traces_for(&state, t))), [HashSet::from([1, 2, 3]), HashSet::from([2, 4])]);
        let lines: Vec<_> = state.recent(10).into_iter().map(|t| (t.trace_id, t.spans, t.error)).collect();
        assert_eq!(lines, [(tid(4), 6, false), (tid(3), 11, true)]);
    }

    #[test]
    fn a_request_keeps_a_worker_that_it_asks_after_another_one() {
        // Worker 1 has asked helper 2 before. Request 3 asks 5 and reads its answer, then asks 1, which fails.
        let worker = [step(1, 1, 10.0, &[]), step(1, 2, 20.0, &[]), step(1, 3, 40.0, &[(2, 2)]), step(1, 4, 111.0, &[(3, 3)])];
        let failed = Span { status: "error", ..step(1, 5, 113.0, &[]) };
        let helper = [step(2, 1, 21.0, &[(1, 2)]), step(2, 2, 30.0, &[])];
        let first = [step(5, 1, 101.0, &[(3, 1)]), step(5, 2, 103.0, &[])];
        let request = [step(3, 1, 100.0, &[]), step(3, 2, 105.0, &[(5, 2)]), step(3, 3, 110.0, &[]), step(3, 4, 115.0, &[(1, 5)])];
        let state = OtelState::default();
        state.insert([&worker[..], &[failed], &helper, &first, &request].concat());
        assert_eq!(HashSet::from_iter(traces_for(&state, 3)), HashSet::from([1, 2, 3, 5]));
        assert_eq!(state.recent(10).into_iter().map(|t| (t.trace_id, t.spans, t.error)).collect::<Vec<_>>(), [(tid(3), 13, true)]);
    }

    #[test]
    fn a_reply_can_come_from_one_that_the_question_was_passed_on_to() {
        // Workers 1, 2 and 3 each live in one trace. Requests ask 1, which passes it on to 2, and that to 3, which replies. 2 has
        // no span for what it sends, only the one that reads.
        let asks = |id: usize, at: f64| {
            let passed_on = [step(1, id, at + 2.0, &[(id, 1)]), step(1, id + 100, at + 4.0, &[]), step(2, id, at + 6.0, &[(1, id + 100)])];
            let answered = [step(3, id, at + 10.0, &[(2, id)]), step(3, id + 100, at + 12.0, &[]), step(id, 2, at + 14.0, &[(3, id + 100)])];
            [&[step(id, 1, at, &[])][..], &passed_on, &answered].concat()
        };
        let state = OtelState::default();
        // The second one asks while the first one still waits.
        state.insert([asks(11, 100.0), asks(12, 103.0)].concat());
        // Others ask only 2 or 3. Those had heard from somebody before, but not from them.
        for (id, worker) in [(13, 3), (14, 2)] {
            let at = id as f64 * 100.0;
            let answer = [step(worker, id, at + 1.0, &[(id, 1)]), step(worker, id + 100, at + 2.0, &[])];
            state.insert([&[step(id, 1, at, &[])][..], &answer, &[step(id, 2, at + 3.0, &[(worker, id + 100)])]].concat());
        }
        assert_eq!(listed(&state, 10), [14, 13, 12, 11]);
        let shown = [11, 12, 13, 14].map(|t| BTreeSet::from_iter(traces_for(&state, t)));
        assert_eq!(shown, [vec![1, 2, 3, 11], vec![1, 2, 3, 12], vec![3, 13], vec![2, 3, 14]].map(BTreeSet::from_iter));
    }

    #[test]
    fn a_job_that_shares_a_worker_with_a_request_keeps_its_own_work() {
        // Request 1 and job 2 ask worker 3, which reads both messages in one go, and both read its reply. Job 2 was queued by
        // script 9, and fails.
        let request = vec![step(1, 1, 100.0, &[]), step(1, 2, 110.0, &[(3, 2)])];
        let job = vec![step(2, 1, 90.0, &[(9, 1)]), step(2, 2, 101.0, &[]), Span { status: "error", ..step(2, 3, 110.0, &[(3, 2)]) }];
        let worker = vec![step(3, 1, 105.0, &[(1, 1), (2, 2)]), step(3, 2, 108.0, &[])];
        let script = vec![step(9, 1, 80.0, &[])];
        for order in [[0, 1, 2, 3], [3, 2, 1, 0], [2, 0, 3, 1], [1, 3, 0, 2]] {
            let state = OtelState::default();
            for i in order {
                state.insert([&request, &job, &worker, &script][i].clone());
            }
            let lines: Vec<_> = state.recent(10).into_iter().map(|t| (t.trace_id, t.spans, t.error)).collect();
            assert_eq!(lines, [(tid(1), 4, false), (tid(9), 6, true)]);
            assert_eq!(HashSet::from_iter(traces_for(&state, 1)), HashSet::from([1, 3]));
            assert_eq!(HashSet::from_iter(traces_for(&state, 9)), HashSet::from([9, 2, 3]));
            assert_eq!([1, 2, 9].map(|t| state.trace(&tid(t)).unwrap().line), [tid(1), tid(9), tid(9)]);
        }
    }

    #[test]
    fn a_line_says_what_opening_it_shows() {
        // Request 1 asks worker 2, which asks service 4. That one is busy with a request of its own, and tells 1 of it.
        let state = OtelState::default();
        let call = |trace: usize, start_ms: f64| Span { kind: "server", ..step(trace, 1, start_ms, &[]) };
        let failed = Span { status: "error", ..step(4, 2, 108.0, &[(2, 1)]) };
        state.insert(vec![call(1, 102.0), step(2, 1, 104.0, &[(1, 1)]), call(4, 106.0), failed, step(1, 2, 111.0, &[(4, 1)])]);
        // Each of them led to the others, and what 1 had asked for failed at 4.
        let lines: Vec<_> = state.recent(10).into_iter().map(|t| (t.trace_id, t.spans, t.error)).collect();
        assert_eq!(lines, [(tid(1), 5, true)]);
        assert_eq!([4, 1].map(|t| traces_for(&state, t)), [[1, 2, 4, 4, 1]; 2]);
        assert_eq!(state.trace(&tid(4)).unwrap().line, tid(1));
    }

    #[test]
    fn an_answer_is_told_from_a_question_however_exact_the_times_are() {
        // When a script asks, worker 1 reads that and answers, and the script reads the answer. Only the times say who asked.
        let quick = [100.0, 100.2, 100.4, 101.5];
        let worker_in_whole_milliseconds = [100.7, 100.0, 100.0, 102.1];
        let both_waited_for_it = [100.0, 60.0, 103.0, 90.0];
        for times in [quick, worker_in_whole_milliseconds, both_waited_for_it] {
            let asks = |id: usize, more: f64| {
                let [asked, heard, answered, read] = times.map(|t| t + more);
                [step(id, 1, asked, &[]), step(1, id, heard, &[(id, 1)]), step(1, id + 100, answered, &[]), step(id, 2, read, &[(1, id + 100)])]
            };
            let state = OtelState::default();
            state.insert([&[step(1, 1, 50.0, &[])][..], &asks(2, 0.0), &asks(3, 100.0)].concat());
            assert_eq!(listed(&state, 10), [3, 2], "{times:?}");
            assert_eq!([2, 3].map(|t| BTreeSet::from_iter(traces_for(&state, t))), [BTreeSet::from([1, 2]), BTreeSet::from([1, 3])], "{times:?}");
        }
    }

    #[test]
    fn a_loop_without_a_beginning_is_named_after_the_one_most_likely_to_have_asked() {
        // Both ask the other before they hear from it. The one that began later is the likelier one here.
        for (earlier, later) in [("internal", "server"), ("consumer", "server"), ("consumer", "internal"), ("consumer", "client")] {
            let state = OtelState::default();
            state.insert(vec![Span { kind: earlier, ..step(1, 1, 50.0, &[]) }, Span { kind: later, ..step(2, 1, 100.0, &[]) }]);
            state.insert(vec![step(1, 2, 101.0, &[]), step(2, 2, 101.0, &[]), step(1, 3, 104.0, &[(2, 2)]), step(2, 3, 104.0, &[(1, 2)])]);
            assert_eq!(listed(&state, 10), [2], "{earlier}, {later}");
            assert_eq!(traces_for(&state, 2).len(), 6, "{earlier}, {later}");
        }
    }

    #[test]
    fn a_worker_that_was_dropped_and_goes_on_starts_anew() {
        // Worker 1 lives in one trace. It asked helper 2, which told mailer 3.
        let state = OtelState::default();
        state.insert(vec![linked(1, &[]), linked(2, &[1]), linked(3, &[2])]);
        assert!(state.0.lock().unwrap().drop_oldest());
        // Then it reads a message of request 5, and asks helper 6.
        state.insert(vec![linked(5, &[]), linked(1, &[5]), linked(6, &[1])]);
        // More than once, as sets have no fixed order.
        for _ in 0..50 {
            assert_eq!(listed(&state, 10), [5, 2]);
            assert_eq!([1, 6, 2, 3].map(|t| state.trace(&tid(t)).unwrap().line), [tid(5), tid(5), tid(2), tid(2)]);
            assert_eq!((traces_for(&state, 5), traces_for(&state, 1)), (vec![1, 5, 6], vec![1, 5, 6]));
            // The message that 2 read is gone.
            assert_eq!(traces_for(&state, 2), [2, 3]);
        }
    }

    /// Throws a die with `n` sides, numbered from 0. Every run throws the same.
    fn dice() -> impl FnMut(usize) -> usize {
        let mut seed = 0x9E37_79B9_7F4A_7C15_u64;
        move |n| {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            (seed >> 11) as usize % n
        }
    }

    #[test]
    fn a_request_shows_its_own_work_however_its_jobs_are_read() {
        let mut any = dice();
        for case in 0..150 {
            // Requests whose jobs go through one to three queues. Whoever reads a queue takes up to `batch` messages at
            // once, in a trace of its own. For each it asks up to three helpers, then hands it on. The last one answers.
            let (requests, queues, batch) = (2 + any(6), 1 + case % 3, 1 + any(4));
            let mut spans = Vec::new();
            // What each trace led to. Answers don't count.
            let mut led_to: Vec<Vec<usize>> = vec![vec![]; requests + 1];
            // When a message was sent, for which request, and by which span.
            let mut sent = Vec::new();
            for id in 1..=requests {
                let at = 100 + any(60);
                spans.push(Span { kind: ["server", "internal"][any(2)], ..step(id, 1, at as f64, &[]) });
                sent.push((at, id, (id, 1)));
            }
            for queue in 1..=queues {
                let mut waiting = std::mem::take(&mut sent);
                waiting.sort_unstable();
                while !waiting.is_empty() {
                    let mut at = waiting[0].0 + 1 + any(20);
                    let count = waiting.iter().take(batch).take_while(|m| m.0 < at).count();
                    let read: Vec<_> = waiting.drain(..count).collect();
                    let job = led_to.len();
                    led_to.push(vec![]);
                    // The reader can have begun to wait long before.
                    let links: Vec<_> = read.iter().map(|m| m.2).collect();
                    spans.push(Span { kind: "consumer", ..step(job, 1, [at, 50][any(2)] as f64, &links) });
                    for (i, (_, request, (from, _))) in read.into_iter().enumerate() {
                        led_to[from].push(job);
                        let id = 10 * (i + 1);
                        for ask in 1..=any(4) {
                            let helper = led_to.len();
                            led_to.push(vec![]);
                            led_to[job].push(helper);
                            at += 1 + any(9);
                            spans.extend([step(job, id + ask, at as f64, &[]), step(helper, 1, at as f64 + 2.0, &[(job, id + ask)])]);
                            at += 6;
                            spans.extend([step(helper, 2, at as f64 - 2.0, &[]), step(job, id + ask + 3, at as f64, &[(helper, 2)])]);
                        }
                        at += 1 + any(9);
                        spans.push(step(job, id, at as f64, &[]));
                        if queue < queues {
                            sent.push((at, request, (job, id)));
                        } else {
                            spans.push(step(request, 2, at as f64 + 5.0, &[(job, id)]));
                        }
                    }
                }
            }
            spans.sort_by_cached_key(|_| any(1000));
            let state = OtelState::default();
            state.insert(spans);
            let shape = format!("{case}: {requests} requests, {queues} queues, {batch} at once");
            assert_eq!(BTreeSet::from_iter(listed(&state, 100)), (1..=requests).collect(), "{shape}");
            for id in 1..=requests {
                let mut own = BTreeSet::new();
                let mut todo = vec![id];
                while let Some(t) = todo.pop() {
                    if own.insert(t) {
                        todo.extend(&led_to[t]);
                    }
                }
                assert_eq!(BTreeSet::from_iter(traces_for(&state, id)), own, "{shape}, request {id}");
            }
        }
    }

    #[test]
    fn every_trace_is_in_the_list_whatever_reads_whatever() {
        let mut any = dice();
        for case in 0..1000 {
            let traces = 4 + any(4);
            let mut spans = Vec::new();
            for i in 0..traces * 2 {
                let links = (0..any(3)).map(|_| Link { trace_id: tid(1 + any(traces)), span_id: format!("{:016x}", any(2)) }).collect();
                // No two begin at the same time, or the first to arrive would name the trace.
                let start_ms = (any(40) * 100 + i) as f64 / 10.0;
                let status = STATUSES[any(3)];
                spans.push(Span { span_id: format!("{:016x}", i % 2), kind: KINDS[1 + any(5)], start_ms, status, links, ..linked(1 + i / 2, &[]) });
            }
            let lines = |state: &OtelState, spans: &[Span]| {
                let list = state.recent(100);
                for t in &list {
                    let opened = state.spans_for(std::slice::from_ref(&t.trace_id));
                    let shows = (opened.len(), opened.iter().any(|s| s.status == "error"), state.revision(std::slice::from_ref(&t.trace_id)));
                    assert_eq!((t.spans, t.error, t.revision), shows, "{case}: {t:?} {spans:?}");
                }
                let stored: HashSet<String> = state.0.lock().unwrap().order.iter().cloned().collect();
                let shown: HashSet<String> = list.iter().flat_map(|t| state.spans_for(std::slice::from_ref(&t.trace_id))).map(|s| s.trace_id).collect();
                assert_eq!(shown, stored, "{case}: {list:?} {spans:?}");
                // Where the window marks the line of an opened trace.
                let listed: BTreeSet<String> = list.into_iter().map(|t| t.trace_id).collect();
                assert!(stored.iter().all(|t| listed.contains(&state.trace(t).unwrap().line)), "{case}: {listed:?} {spans:?}");
                listed
            };
            let [state, other] = [(); 2].map(|()| {
                spans.sort_by_cached_key(|_| any(1000));
                let state = OtelState::default();
                state.insert(spans.clone());
                state
            });
            assert_eq!(state.0.lock().unwrap().order.len(), traces);
            assert_eq!(lines(&state, &spans), lines(&other, &spans), "{case}: {spans:?}");
            // A full store drops traces, and some of them go on.
            for i in 0..spans.len() {
                if any(2) == 0 {
                    state.0.lock().unwrap().drop_oldest();
                }
                state.insert_new(vec![spans[i].clone()]);
                if i % 4 == 3 {
                    lines(&state, &spans);
                }
            }
        }
    }

    /// How long this thread has worked. Unlike a clock, it doesn't count the time that a busy machine gives to others.
    #[cfg(unix)]
    fn worked() -> Duration {
        let mut time = libc::timespec { tv_sec: 0, tv_nsec: 0 };
        assert_eq!(unsafe { libc::clock_gettime(libc::CLOCK_THREAD_CPUTIME_ID, &mut time) }, 0);
        Duration::new(time.tv_sec as u64, time.tv_nsec as u32)
    }

    #[cfg(not(unix))]
    fn worked() -> Duration {
        UNIX_EPOCH.elapsed().unwrap()
    }

    #[test]
    fn many_replies_dont_make_reading_slow() {
        const N: usize = 300;
        let server = |id: usize, links: &[usize]| Span { kind: "server", ..linked(id, links) };
        let all: Vec<usize> = (2..=N + 1).collect();
        // One request asks many workers and reads all their replies.
        let one_asks_many = all.iter().map(|&t| linked(t, &[1])).chain([server(1, &all)]).collect();
        // Many requests are answered by one worker, or it hands each on to another one that answers.
        let one_answers_many = all.iter().map(|&t| server(t, &[1])).chain([linked(1, &all)]).collect();
        let others_answer = all.iter().flat_map(|&t| [server(t, &[t + N]), linked(t + N, &[1])]).chain([linked(1, &all)]).collect();
        // Many requests each queue a job, and one worker reads all the jobs in one go and answers.
        let jobs: Vec<usize> = all.iter().map(|&t| t + N).collect();
        let one_answers_jobs = all.iter().flat_map(|&t| [server(t, &[1]), linked(t + N, &[t])]).chain([linked(1, &jobs)]).collect();
        let shapes: [(Vec<Span>, usize, usize, usize); 4] =
            [(one_asks_many, 1, 1, MAX_TRACES), (one_answers_many, 2, 100, 2), (others_answer, 2, 100, MAX_TRACES), (one_answers_jobs, 2, 100, 3)];
        for (i, (spans, asked, lines, shown)) in shapes.into_iter().enumerate() {
            let state = OtelState::default();
            state.insert(spans);
            let begun = worked();
            assert_ne!(state.revision(&[tid(asked)]), 0);
            assert_eq!(state.recent(100).len(), lines, "shape {i}");
            assert_eq!(state.trace(&tid(asked)).unwrap().line, tid(asked), "shape {i}");
            assert_eq!(traces_for(&state, asked).len(), shown, "shape {i}");
            // A fraction of it, but this also runs on slow machines.
            let took = worked() - begun;
            assert!(took < Duration::from_secs(3), "shape {i} took {took:?}");
        }
    }

    #[test]
    fn jobs_handed_on_in_batches_dont_make_reading_slow() {
        // 40 clients each queue 30 jobs, one after the other's answer. A worker reads ten at once and hands them on. The next
        // one reads ten of those at once, from all batches of the first, and answers. Each batch has a trace of its own.
        let mut spans = Vec::new();
        for round in 1..=30 {
            let (at, first, second) = (round as f64 * 100.0, round * 100, round * 100 + 10);
            for batch in 0..4 {
                let queued: Vec<_> = (0..40).filter(|c| c % 4 == batch).map(|c| (c + 1, 2 * round)).collect();
                let handed_on: Vec<_> = (0..40).filter(|c| c / 10 == batch).map(|c| (first + c % 4, c + 2)).collect();
                spans.extend([step(first + batch, 1, at + 10.0, &queued), step(second + batch, 1, at + 30.0, &handed_on)]);
            }
            for c in 0..40 {
                spans.extend([step(c + 1, 2 * round, at, &[]), step(first + c % 4, c + 2, at + 20.0, &[])]);
                spans.extend([step(second + c / 10, c + 2, at + 40.0, &[]), step(c + 1, 2 * round + 1, at + 50.0, &[(second + c / 10, c + 2)])]);
            }
        }
        let state = OtelState::default();
        state.insert(spans);
        let begun = worked();
        assert_ne!(state.revision(&[tid(1)]), 0);
        assert_eq!(BTreeSet::from_iter(listed(&state, 100)), (1..=40).collect());
        assert_eq!(state.trace(&tid(1)).unwrap().line, tid(1));
        // In each round one batch of the first worker and, as that had jobs for them, all four of the second.
        assert_eq!(BTreeSet::from_iter(traces_for(&state, 1)).len(), 1 + 30 * 5);
        // A fraction of it, but this also runs on slow machines.
        let took = worked() - begun;
        assert!(took < Duration::from_secs(3), "{took:?}");
    }

    #[test]
    fn thousands_of_quick_answers_dont_make_reading_slow() {
        // Worker 1 answers so soon that the times don't say who asked, and nothing began with a call. It was there first.
        let one = |i: usize| {
            let at = i as f64 * 10.0;
            [step(i, 1, at, &[]), step(1, i, at + 0.2, &[(i, 1)]), step(i, 2, at + 0.4, &[(1, i)])]
        };
        let state = OtelState::default();
        state.insert(vec![step(1, 1, 0.0, &[])]);
        state.insert((2..4000).flat_map(one).collect());
        let begun = worked();
        assert_eq!(state.recent(100).iter().map(|t| (t.trace_id.clone(), t.spans)).collect::<Vec<_>>(), [(tid(1), 1 + 3 * 3998)]);
        assert_eq!(state.trace(&tid(3000)).unwrap().line, tid(1));
        // A fraction of it, but this also runs on slow machines.
        let took = worked() - begun;
        assert!(took < Duration::from_secs(3), "{took:?}");
    }

    #[test]
    fn a_full_store_is_read_fast() {
        // Requests that read their worker's reply, and a job that keeps starting itself.
        let pairs = (1..=MAX_SPANS).map(|t| linked(t, &[if t % 2 == 0 { t - 1 } else { t + 1 }])).collect();
        let runs = (1..=MAX_SPANS).map(|t| linked(t, &[t - 1])).collect();
        for (what, spans) in [("pairs", pairs), ("runs", runs)] {
            let state = OtelState::default();
            state.insert(spans);
            let begun = worked();
            for _ in 0..20 {
                assert_eq!(state.recent(100).len(), 100, "{what}");
                assert!(state.trace(&tid(MAX_SPANS - 500)).is_some());
            }
            // A fraction of it, but this also runs on slow machines.
            let took = worked() - begun;
            assert!(took < Duration::from_secs(3), "{what} took {took:?}");
        }
    }

    #[test]
    fn following_a_trace_counts_all_the_work_it_led_to() {
        let state = OtelState::default();
        state.insert((1..=300).map(|t| linked(t, &[t - t.min(100)])).collect());
        state.insert(vec![Span { status: "error", ..linked(301, &[300]) }]);
        let request = state.trace(&tid(100)).unwrap();
        // 200 and 300 read its messages in turn, and the last one failed.
        assert_eq!((request.summary.spans, request.summary.duration_ms, request.summary.error), (4, 201.0, true));
    }

    #[test]
    fn a_trace_can_be_followed_when_its_line_is_gone() {
        let state = OtelState::default();
        assert!(state.trace(&tid(2)).is_none());
        // A worker's spans come first, so it has a line of its own.
        state.insert(vec![linked(2, &[1])]);
        let own = state.trace(&tid(2)).unwrap();
        assert_eq!((own.summary.spans, own.summary.error, own.line), (1, false, tid(2)));

        // Then its sender's. The worker goes on, and fails.
        state.insert(vec![linked(1, &[]), Span { name: "charge card".into(), status: "error", ..linked(2, &[]) }]);
        assert_eq!(listed(&state, 10), [1]);
        // With its sender's span, which opening it shows too.
        let expected = serde_json::json!({
            "traceId": tid(2), "rootName": "", "service": "s", "startMs": 2.0, "durationMs": 0.0, "spans": 3, "running": 0, "error": true,
            "revision": state.revision(&[tid(2)]), "line": tid(1)
        });
        assert_eq!(serde_json::to_value(state.trace(&tid(2))).unwrap(), expected);
        assert_eq!(traces_for(&state, 2).len(), 3);
    }

    #[test]
    fn a_job_that_keeps_starting_itself_stays_in_the_list() {
        // Each run sends the message for the next one, so all runs are linked, but opening a trace
        // follows only so many links: the newest run has to be in one that is listed.
        let state = OtelState::default();
        for run in 1..=30 {
            state.insert(vec![linked(run, &[run - 1])]);
        }
        let recent = state.recent(10);
        assert!(opened(&state, &recent[0]).contains(&30));
        let mut shown: Vec<usize> = recent.iter().flat_map(|s| opened(&state, s)).collect();
        shown.sort();
        assert_eq!(shown, (1..=30).collect::<Vec<_>>(), "every run once");

        // 2 is listed for the newest of ten runs and shows 1 as its sender, but not what else 1 sent.
        let state = OtelState::default();
        state.insert(vec![linked(99, &[1])]);
        state.insert((1..=10).map(|run| linked(run, &[run - 1])).collect());
        let recent = state.recent(10);
        assert!(recent.iter().any(|s| opened(&state, s).contains(&99)), "{recent:?}");
    }

    #[test]
    fn a_recent_trace_is_named_after_its_first_span() {
        use span::SpanKind::*;
        let named = |spans: Vec<PSpan>| {
            let state = OtelState::default();
            state.insert(flatten(ExportTraceServiceRequest { resource_spans: vec![resource(Some("web"), spans)] }));
            state.recent(1).remove(0).root_name
        };
        // Children end first, so they arrive first, and Node's clock can give both the same start.
        let child = pspan(T1, "2222222222222222", "1111111111111111", "middleware", Internal, 0, 10, vec![]);
        assert_eq!(named(vec![child.clone(), pspan(T1, "1111111111111111", "", "GET /users", Server, 0, 20, vec![])]), "GET /users");
        // Called by something that sends no spans itself, such as a page in the browser.
        assert_eq!(named(vec![child, pspan(T1, "1111111111111111", "9999999999999999", "GET /users", Server, 0, 20, vec![])]), "GET /users");
        // Without a route, SDKs name the span after the method alone.
        let bare = |attributes| named(vec![pspan(T1, "1111111111111111", "", "GET", Server, 0, 20, attributes)]);
        assert_eq!(bare(vec![kv("url.path", "/users/42")]), "GET /users/42");
        assert_eq!(bare(vec![kv("http.target", "/users?email=a@b.c")]), "GET /users");
        assert_eq!(bare(vec![]), "GET");
        // A broken trace where every span has a parent.
        let mut loops = vec![linked(1, &[])];
        loops[0].parent_span_id = Some(loops[0].span_id.clone());
        loops[0].name = "odd".into();
        let state = OtelState::default();
        state.insert(loops);
        assert_eq!(state.recent(1)[0].root_name, "odd");
    }

    #[test]
    fn services_that_sent_something_are_remembered() {
        let state = OtelState::default();
        assert!(state.last_seen().is_empty());
        let before = now_ms() as f64;
        state.insert(flatten(sample()));
        let seen = state.last_seen();
        let mut names: Vec<&str> = seen.keys().map(String::as_str).collect();
        names.sort();
        assert_eq!(names, ["unknown", "web", "worker"]);
        // When it arrived, whatever time its spans carry.
        assert!(seen.values().all(|&at| (before..=now_ms() as f64).contains(&at)), "{seen:?}");
        // Also once a chattier service has pushed its spans out.
        state.insert((0..MAX_SPANS).map(|_| linked(7, &[])).collect());
        assert!(state.spans_for(&[T1.into()]).is_empty());
        assert_eq!(state.last_seen()["web"], seen["web"]);
        assert!(state.last_seen().contains_key("s"));
    }

    #[test]
    fn only_so_many_service_names_are_remembered() {
        // Test runs and one-off jobs can put an id in their name.
        let state = OtelState::default();
        let named = |name: String| Span { service: name, ..linked(1, &[]) };
        state.insert(vec![named("web".into())]);
        let later = || std::thread::sleep(Duration::from_millis(2));
        later();
        state.insert((1..MAX_SERVICES).map(|i| named(format!("run-{i}"))).collect());
        assert_eq!(state.last_seen().len(), MAX_SERVICES);
        // The one heard from longest ago goes, which is no longer "web" once it sent something again.
        later();
        state.insert(vec![named("web".into())]);
        later();
        state.insert(vec![named("new".into())]);
        let seen = state.last_seen();
        assert!(seen.len() == MAX_SERVICES && seen.contains_key("web") && seen.contains_key("new"));
        // Many at once.
        state.insert((0..5000).map(|i| named(format!("job-{i}"))).collect());
        assert_eq!(state.last_seen().len(), MAX_SERVICES);

        // Nor is a name kept that is a whole text.
        let long = ExportTraceServiceRequest { resource_spans: vec![resource(Some(&"é".repeat(5000)), vec![PSpan::default()])] };
        assert_eq!(flatten(long)[0].service, "é".repeat(MAX_NAME));
        let start = begin(T1, ID, &"é".repeat(5000), serde_json::json!({}));
        assert_eq!(decode_starts(start.to_string().as_bytes(), false).unwrap()[0].service, "é".repeat(MAX_NAME));
    }

    #[test]
    fn a_service_is_heard_from_when_what_it_began_ends() {
        let state = OtelState::default();
        state.insert_new(vec![Span { in_progress: true, ..linked(1, &[]) }]);
        let began = state.last_seen()["s"];
        std::thread::sleep(Duration::from_millis(5));
        state.insert_new(vec![linked(1, &[])]);
        assert!(state.last_seen()["s"] >= began + 5.0, "{began} {:?}", state.last_seen());
    }

    fn num(key: &str, v: i64) -> KeyValue {
        KeyValue { key: key.into(), value: Some(AnyValue { value: Some(Value::IntValue(v)) }), ..Default::default() }
    }

    /// `span` as it is stored after being received.
    fn received(span: PSpan) -> Span {
        flatten(ExportTraceServiceRequest { resource_spans: vec![resource(Some("ai"), vec![span])] }).remove(0)
    }

    fn with_attrs(attributes: Vec<KeyValue>) -> PSpan {
        pspan(T1, "1111111111111111", "", "chat", span::SpanKind::Client, 0, 1, attributes)
    }

    fn attr<'a>(s: &'a Span, key: &str) -> Option<&'a str> {
        s.attributes.iter().find(|(k, _)| k == key).map(|(_, v)| v.as_str())
    }

    #[test]
    fn token_counts_are_not_secrets() {
        let usage = r#"{"input_tokens":1240,"output_tokens":310,"details":{"cached_tokens":[7,0.5]}}"#;
        let s = received(with_attrs(vec![
            num("gen_ai.usage.input_tokens", 1240),
            kv("gen_ai.usage.completion_tokens", "310"),
            num("llm.token_count.prompt", 1240),
            num("llm.token_count.prompt_details.cache_read", 7),
            // As the AI SDK, Pydantic AI and OpenInference name them, and a limit.
            num("ai.usage.inputTokens", 1240),
            num("gen_ai.aggregated_usage.input_tokens", 1240),
            num("decision.token_count.input", 1240),
            num("gen_ai.request.max_tokens", 4096),
            kv("langfuse.observation.usage_details", usage),
            // Not counts, so still secrets.
            kv("access_token", "abc"),
            num("access_token.id", 42),
            kv("gen_ai.request.header.authorization", "Bearer abc"),
            kv("gen_ai.usage.access_token", "sk-live"),
            kv("llm.token_count.note", "sk-live"),
            kv("refresh_tokens", "[a1b2, c3d4]"),
        ]));
        let attrs: Vec<(&str, &str)> = s.attributes.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
        assert_eq!(
            attrs,
            [
                ("gen_ai.usage.input_tokens", "1240"),
                ("gen_ai.usage.completion_tokens", "310"),
                ("llm.token_count.prompt", "1240"),
                ("llm.token_count.prompt_details.cache_read", "7"),
                ("ai.usage.inputTokens", "1240"),
                ("gen_ai.aggregated_usage.input_tokens", "1240"),
                ("decision.token_count.input", "1240"),
                ("gen_ai.request.max_tokens", "4096"),
                ("langfuse.observation.usage_details", usage),
                ("access_token", MASK),
                ("access_token.id", MASK),
                ("gen_ai.request.header.authorization", MASK),
                ("gen_ai.usage.access_token", MASK),
                ("llm.token_count.note", MASK),
                ("refresh_tokens", MASK),
            ]
        );
        let s = received(with_attrs(vec![kv("langfuse.observation.usage_details", r#"{"input":1,"token":"sk-live"}"#)]));
        assert_eq!(attr(&s, "langfuse.observation.usage_details"), Some(r#"{"input":1,"token":"••••••"}"#));
    }

    #[test]
    fn token_counts_are_shown_when_details_are_missing() {
        const KEY: &str = "langfuse.observation.usage_details";
        // As langfuse 4.18.0 sends it for a model server that gives no details.
        let missing =
            r#"{"completion_tokens": 310, "prompt_tokens": 1240, "total_tokens": 1550, "completion_tokens_details": null, "prompt_tokens_details": null}"#;
        let flag = r#"{"prompt_tokens": 1240, "is_byok": false, "prompt_tokens_details": {"cached_tokens": null}}"#;
        for usage in [missing, flag] {
            assert_eq!(attr(&received(with_attrs(vec![kv(KEY, usage)])), KEY), Some(usage));
        }
        // Text next to them can still be a secret.
        let s = received(with_attrs(vec![kv(KEY, r#"{"details":null,"cached":false,"list":[{"api_token":"sk-live"}]}"#)]));
        assert_eq!(attr(&s, KEY), Some(r#"{"details":null,"cached":false,"list":[{"api_token":"••••••"}]}"#));
    }

    #[test]
    fn the_langfuse_path_works_like_the_standard_one() {
        const PATH: &str = "/api/public/otel/v1/traces";
        let (state, port) = start(&[0]);
        let port = port.unwrap();
        let protobuf = ("content-type", "application/x-protobuf");
        assert_eq!(post(port, PATH, &[protobuf, ("authorization", "Basic cGs6c2s=")], sample().encode_to_vec()), (200, vec![]));
        assert_eq!(state.spans_for(&[T1.into()]).len(), 5);
        assert_eq!(state.status().spans, 6);
        // A fresh receiver, because one that has these spans already stores them only once.
        let (from_json, json_port) = start(&[0]);
        let json = serde_json::to_vec(&sample()).unwrap();
        assert_eq!(post(json_port.unwrap(), PATH, &[("content-type", "application/json")], json), (200, b"{}".to_vec()));
        assert_eq!(from_json.status().spans, 6);

        assert_eq!(post(port, PATH, &[protobuf], vec![0xff, 0xff, 0xff]).0, 400);
        assert_eq!(post(port, PATH, &[("content-type", "text/plain")], vec![]).0, 415);
        assert_eq!(post(port, PATH, &[protobuf, ("origin", "https://evil.example")], vec![]).0, 403);
        assert_eq!(state.status().spans, 6);
    }

    #[test]
    fn the_attributes_that_matter_are_kept_first() {
        let own = |n: usize| (0..n).map(|i| kv(&format!("app.item{i}"), "x"));
        // Up to the limit nothing is dropped or moved.
        let s = received(with_attrs(own(MAX_ATTRS - 1).chain([num("gen_ai.usage.input_tokens", 5)]).collect()));
        assert_eq!((s.attributes.len(), s.attributes[0].0.as_str(), s.attributes[127].0.as_str()), (128, "app.item0", "gen_ai.usage.input_tokens"));

        let known = ["gen_ai.request.model", "llm.model_name", "langfuse.trace.name", "openinference.span.kind", "db.system", "messaging.system", "http.route"];
        let s = received(with_attrs(own(300).chain(known.map(|k| kv(k, "y"))).collect()));
        assert_eq!(s.attributes.len(), 128);
        for key in known {
            assert_eq!(attr(&s, key), Some("y"), "{key}");
        }
        assert_eq!((attr(&s, "app.item0"), attr(&s, "app.item299")), (Some("x"), None));

        // A long conversation has an attribute per message; the model and the counts come after them.
        let messages = (0..300).map(|i| kv(&format!("llm.input_messages.{i}.message.content"), "hi"));
        let s = received(with_attrs(messages.chain([kv("llm.model_name", "m"), num("llm.token_count.total", 9)]).collect()));
        assert_eq!((s.attributes.len(), attr(&s, "llm.model_name"), attr(&s, "llm.token_count.total")), (128, Some("m"), Some("9")));
        assert!(attr(&s, "llm.input_messages.0.message.content").is_some() && attr(&s, "llm.input_messages.299.message.content").is_none());
    }

    /// The journey and its AI details go by these, so a span that is full of other attributes has to have them too.
    #[test]
    fn every_name_the_window_reads_is_kept() {
        let sources = [
            include_str!("../../src/flows/ai.ts"),
            include_str!("../../src/flows/gaps.ts"),
            include_str!("../../src/flows/journey.ts"),
            include_str!("../../src/flows/spans.ts"),
        ];
        // Texts in there that look like names, but are values of attributes or names of spans.
        const OTHER: [&str; 6] = ["openai.chat", "microsoft.sql_server", "oracle.db", "pg.connect", "socket.io", "ai.settings.maxRetries"];
        let is_name = |s: &&str| s.contains('.') && s.split('.').all(|w| !w.is_empty() && w.bytes().all(|b| b.is_ascii_alphabetic() || b == b'_'));
        let mut read: HashSet<&str> = sources.iter().flat_map(|s| s.split('"')).filter(is_name).filter(|s| !OTHER.contains(s)).collect();
        assert!(read.len() > 60 && ["session.id", "rpc.method", "ai.toolCall.name"].iter().all(|k| read.contains(k)), "{read:?}");
        read.extend(["final_result", "tool_arguments", "tool_response", "express.type", "asgi.event.type", "user.id"]);
        // An application can also add its own to those of the AI SDK.
        let own = (0..300).flat_map(|i| [kv(&format!("app.item{i}"), "x"), kv(&format!("ai.telemetry.metadata.item{i}"), "x")]);
        let s = received(with_attrs(own.chain(read.iter().map(|k| kv(k, "1"))).collect()));
        let lost: Vec<&&str> = read.iter().filter(|k| attr(&s, k).is_none()).collect();
        assert!(lost.is_empty(), "{lost:?}");
    }

    #[test]
    fn secrets_are_masked_by_the_name_of_their_attribute() {
        for key in [
            "api_key",
            "llm.apiKey",
            "openai.apikey",
            "http.request.header.x-api-key",
            "app.private_key",
            "ssh.private-key",
            "client_secret",
            "key.passphrase",
            "db.passwd",
            "aws.credentials",
            "storage.access_key",
            "rpc.metadata.set-cookie",
        ] {
            assert_eq!(attr(&received(with_attrs(vec![kv(key, "hunter2")])), key), Some(MASK), "{key}");
        }
        for key in ["cache.key", "db.redis.key", "messaging.kafka.message.key", "traceloop.prompt.key", "user.id", "session.id", "monkey.keys"] {
            assert_eq!(attr(&received(with_attrs(vec![kv(key, "user:42")])), key), Some("user:42"), "{key}");
        }
    }

    #[test]
    fn a_long_conversation_keeps_its_answer() {
        // A message of the history (its number goes in `#`), then the answer's text and tool call:
        // OpenInference's names, then OpenLLMetry's.
        let styles = [
            ("llm.input_messages.#.message", "llm.output_messages.0.message.content", "llm.output_messages.0.message.tool_calls.0.tool_call.function.name"),
            ("gen_ai.prompt.#", "gen_ai.completion.0.content", "gen_ai.completion.0.tool_calls.0.name"),
        ];
        for (message, text, tool) in styles {
            let message = |i: usize, k: &str| format!("{}.{k}", message.replace('#', &i.to_string()));
            for messages in [10, 61, 62, 70, 300] {
                // In the order an SDK learns them: the answer comes last.
                let mut all: Vec<_> = (0..messages).flat_map(|i| ["role", "content"].map(|k| kv(&message(i, k), "x"))).collect();
                all.extend([kv("input.value", "question"), num("llm.token_count.total", 9), kv("output.value", "answer")]);
                all.extend([kv(text, "answer"), kv(tool, "search_orders")]);
                let total = all.len();
                let s = received(with_attrs(all));
                assert_eq!(s.attributes.len(), total.min(MAX_ATTRS));
                assert_eq!((attr(&s, "input.value"), attr(&s, "output.value")), (Some("question"), Some("answer")), "{messages}");
                assert_eq!((attr(&s, text), attr(&s, tool)), (Some("answer"), Some("search_orders")), "{messages}");
                assert_eq!((attr(&s, "llm.token_count.total"), attr(&s, &message(0, "content"))), (Some("9"), Some("x")), "{messages}");
            }
        }
    }

    #[test]
    fn one_message_of_many_parts_leaves_room_for_the_answer() {
        let parts = (0..200).map(|i| kv(&format!("llm.input_messages.0.message.contents.{i}.message_content.text"), "part"));
        let s = received(with_attrs(parts.chain([kv("llm.output_messages.0.message.content", "the answer")]).collect()));
        assert_eq!((s.attributes.len(), attr(&s, "llm.output_messages.0.message.content")), (MAX_ATTRS, Some("the answer")));
    }

    #[test]
    fn long_values_are_cut_after_secrets_are_masked() {
        let fits = "a".repeat(MAX_VALUE);
        // Two-byte characters, off by one, so the limit falls inside one.
        let long = format!("a{}", "é".repeat(MAX_VALUE));
        // The limit falls inside the password, before the `@` that shows it is one.
        let secret = format!("{} postgres://app:devpass@db:5432/app {}", "b".repeat(MAX_VALUE - 20), "c".repeat(1000));
        let mut span = with_attrs(vec![kv("gen_ai.a", &fits), kv("gen_ai.b", &long), kv("gen_ai.c", &secret)]);
        span.status = Some(PStatus { code: 2, message: long.clone() });
        let s = received(span);
        assert_eq!(attr(&s, "gen_ai.a"), Some(fits.as_str()));
        let b = attr(&s, "gen_ai.b").unwrap();
        assert_eq!(b, format!("a{}{CUT}", "é".repeat(MAX_VALUE / 2 - 1)));
        assert_eq!(s.status_message.as_deref(), Some(b));
        let c = attr(&s, "gen_ai.c").unwrap();
        assert!(c.ends_with(CUT) && !c.contains("devp"), "{}", &c[MAX_VALUE - 40..]);
        assert!(s.attributes.iter().all(|(_, v)| v.capacity() <= MAX_VALUE + CUT.len()), "the memory of the full text is given back");
    }

    #[test]
    fn the_name_of_a_span_is_masked_as_well() {
        // The journey shows it as the step's text, and saves that with the run.
        let name = "copy postgres://app:devpass@db/x to https://api.example.com/items?api_key=sk_live_1";
        let masked = "copy postgres://••••@db/x to https://api.example.com/items?api_key=••••••";
        let mut span = with_attrs(vec![]);
        span.name = name.into();
        assert_eq!(received(span.clone()).name, masked);
        let start = begin(T1, ID, "web", serde_json::json!({ "name": name })).to_string();
        assert_eq!(decode_starts(start.as_bytes(), false).unwrap()[0].name, masked);
        span.name = "x".repeat(MAX_VALUE + 1);
        assert_eq!(received(span).name, format!("{}{CUT}", "x".repeat(MAX_VALUE)));
    }

    #[test]
    fn events_are_kept() {
        let event = |i: u64, name: &str, attributes| span::Event { time_unix_nano: NS + i * 1_500_000, name: name.into(), attributes, ..Default::default() };
        let mut span = with_attrs(vec![]);
        span.events = vec![
            event(0, "gen_ai.user.message", vec![kv("content", &"x".repeat(MAX_VALUE + 1)), num("gen_ai.usage.input_tokens", 3)]),
            event(1, "login with password=hunter2", (0..200).map(|i| kv(&format!("k{i}"), "v")).collect()),
            event(2, "exception", vec![kv("exception.message", "redis://:hunter2@cache refused"), kv("api_token", "hunter2")]),
        ];
        let s = received(span.clone());
        assert_eq!(s.events[0].attributes[0].1, format!("{}{CUT}", "x".repeat(MAX_VALUE)));
        assert_eq!(s.events[0].attributes[1].1, "3");
        assert_eq!((s.events[1].name.as_str(), s.events[1].attributes.len()), ("login with password=••••••", MAX_ATTRS));
        assert_eq!(
            serde_json::to_value(&s.events[2]).unwrap(),
            serde_json::json!({
                "name": "exception",
                "timeMs": 1_700_000_000_003.0,
                "attributes": [["exception.message", "redis://••••@cache refused"], ["api_token", MASK]],
            })
        );

        // A streamed answer can log an event per chunk. The prompt comes first and the error last.
        span.events = (0..500).map(|i| event(i, &format!("e{i}"), vec![])).collect();
        let kept: Vec<String> = received(span).events.into_iter().map(|e| e.name).collect();
        let expected: Vec<String> = (0..16).chain(484..500).map(|i| format!("e{i}")).collect();
        assert_eq!(kept, expected);
    }

    /// As bullmq 6.9.1 with bullmq-otel 2.0.1 sends it: what went wrong is in events, and the status says nothing.
    #[test]
    fn a_bullmq_job_that_failed_is_a_failed_span() {
        let event = |name: &str, attributes| span::Event { name: name.into(), attributes, ..Default::default() };
        let job = |outcome| {
            let mut span = pspan(T1, "1111111111111111", "", "process emails", span::SpanKind::Consumer, 0, 1, vec![kv("bullmq.queue.name", "emails")]);
            span.events = vec![outcome];
            span
        };
        let failed = job(event("job failed", vec![kv("bullmq.job.failed.reason", "redis://:hunter2@cache refused")]));
        let s = received(failed.clone());
        assert_eq!((s.status, s.status_message.as_deref()), ("error", Some("redis://••••@cache refused")));
        let state = OtelState::default();
        state.insert(vec![s]);
        assert!(state.recent(10)[0].error);

        // A status of its own says more than the event.
        let s = received(PSpan { status: Some(PStatus { code: 2, message: "gave up".into() }), ..failed });
        assert_eq!((s.status, s.status_message.as_deref()), ("error", Some("gave up")));

        // An error that the program coped with is no failure.
        for outcome in [event("job completed", vec![]), event("exception", vec![kv("exception.message", "try again")])] {
            let s = received(job(outcome));
            assert_eq!((s.status, s.status_message), ("unset", None));
        }

        // Nor is a request whose own code notes that some job failed.
        let mut request = pspan(T1, "1111111111111111", "", "GET /reports/:id", span::SpanKind::Server, 0, 1, vec![num("http.response.status_code", 200)]);
        request.events = vec![event("job failed", vec![num("job.id", 42)])];
        let s = received(request);
        assert_eq!((s.status, s.status_message), ("unset", None));
    }

    /// Checks the running totals against a count from scratch, and returns the memory in use.
    fn recount(state: &OtelState) -> usize {
        let g = state.0.lock().unwrap();
        assert_eq!(g.bytes, g.traces.values().flatten().map(Span::bytes).sum::<usize>());
        assert_eq!(g.status.spans, g.traces.values().map(Vec::len).sum::<usize>());
        assert_eq!((g.order.len(), g.changes.last.len()), (g.traces.len(), g.traces.len()));
        g.bytes
    }

    #[test]
    fn memory_is_capped_and_counted_right() {
        let text = |kb: usize| "x".repeat(kb * 1024);
        // Traces of three spans, 200 KB or so each, with everything that takes room.
        let big = |t: usize| {
            let mut spans = vec![linked(t, &[t + 1, 7]), linked(t, &[]), linked(t, &[t])];
            spans[0].attributes = (0..8).map(|i| (format!("gen_ai.{i}"), text(12))).collect();
            spans[1].events = vec![SpanEvent { name: text(1), time_ms: 0.0, attributes: vec![("content".into(), text(90 + t % 20))] }];
            spans[2].status_message = Some(text(4));
            spans
        };
        let one: usize = big(0).iter().map(Span::bytes).sum();
        assert!((191 * 1024..200 * 1024).contains(&one), "about what its texts take: {one}");

        let state = OtelState::default();
        for t in 0..500 {
            // Spans of a trace arrive in separate batches.
            let mut spans = big(t);
            let last = spans.split_off(2);
            state.insert(spans);
            state.insert(last);
            assert!(recount(&state) <= MAX_BYTES);
        }
        let bytes = recount(&state);
        assert!(bytes > MAX_BYTES - 250 * 1024, "nothing is dropped that would have fitted: {bytes}");
        assert!(state.spans_for(&[tid(0)]).is_empty() && state.status().spans < 1500);
        assert_eq!(traces_for(&state, 499).iter().filter(|&&t| t == 499).count(), 3);

        // Many small spans push the big ones out through the other limit.
        state.insert((0..MAX_SPANS).map(|i| linked(1000 + i / 10, &[])).collect());
        assert_eq!(state.status().spans, MAX_SPANS);
        recount(&state);
        assert!(state.0.lock().unwrap().linked_from.is_empty());
    }

    /// A service with two exporters sends each span to two of Auxin's addresses, in any order or at once.
    #[test]
    fn a_span_received_twice_is_stored_once() {
        let (state, port) = start(&[0]);
        let span = |id: &str| format!(r#"{{"traceId":"{T1}","spanId":"{id}","name":"{id}"}}"#);
        let export = |spans: &str| format!(r#"{{"resourceSpans":[{{"scopeSpans":[{{"spans":[{spans}]}}]}}]}}"#);
        let (one, two) = (span("aaaaaaaaaaaaaaaa"), span("bbbbbbbbbbbbbbbb"));

        // As the pass-through does.
        state.insert_new(decode(export(&one).as_bytes(), true, false).unwrap());
        let json = [("content-type", "application/json")];
        assert_eq!(post(port.unwrap(), "/v1/traces", &json, export(&format!("{one},{two}")).into_bytes()).0, 200);
        assert_eq!(names(&state.spans_for(&[T1.into()])), ["aaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbb"]);
        assert_eq!(state.status().spans, 2);
    }

    #[test]
    fn a_span_received_twice_at_the_same_moment_is_stored_once() {
        let state = OtelState::default();
        let together = std::sync::Barrier::new(4);
        let batches: Vec<Vec<Span>> = (0..300u32)
            .map(|trace| {
                let spans = (0..100u64)
                    .map(|i| PSpan { trace_id: [trace.to_be_bytes(); 4].concat(), span_id: i.to_be_bytes().to_vec(), ..Default::default() })
                    .collect();
                let scope_spans = vec![ScopeSpans { spans, ..Default::default() }];
                flatten(ExportTraceServiceRequest { resource_spans: vec![ResourceSpans { scope_spans, ..Default::default() }] })
            })
            .collect();
        std::thread::scope(|s| {
            for _ in 0..4 {
                s.spawn(|| {
                    for batch in &batches {
                        let batch = batch.clone();
                        together.wait();
                        state.insert_new(batch);
                    }
                });
            }
        });
        assert_eq!(state.status().spans, 300 * 100);
    }

    const JSON: (&str, &str) = ("content-type", "application/json");

    /// A start as a helper sends it, for a span of trace `trace`.
    fn begin(trace: &str, id: &str, service: &str, more: serde_json::Value) -> serde_json::Value {
        let mut start = serde_json::json!({ "traceId": trace, "spanId": id, "parentSpanId": null, "name": id, "kind": "internal", "service": service, "startMs": 1000.5, "attributes": [], "links": [] });
        start.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        start
    }

    fn post_starts(port: u16, starts: serde_json::Value) -> u16 {
        post(port, "/v1/auxin/start", &[JSON], starts.to_string().into_bytes()).0
    }

    const ID: &str = "2222222222222222";

    #[test]
    fn a_span_that_has_begun_shows_until_its_end_replaces_it() {
        let (state, port) = start(&[0]);
        let port = port.unwrap();
        let more = serde_json::json!({
            "parentSpanId": "1111111111111111", "name": "SELECT orders", "kind": "client", "startMs": 1_700_000_000_001.5,
            "attributes": [["db.user", "app"], ["server.port", 5432], ["ratio", 0.5], ["cached", false], ["db.password", "devpass"],
                ["url", "postgres://app:devpass@db/app"], ["hosts", ["a", "b"]], ["none", null], ["map", {"k": 1}]],
            "links": [{ "traceId": T3.to_uppercase(), "spanId": "6666666666666666" }],
        });
        assert_eq!(post_starts(port, begin(&T1.to_uppercase(), ID, "web", more)), 200);
        assert_eq!(
            serde_json::to_value(state.spans_for(&[T1.into()])).unwrap(),
            serde_json::json!([{
                "traceId": T1, "spanId": ID, "parentSpanId": "1111111111111111", "name": "SELECT orders", "kind": "client", "service": "web",
                "startMs": 1_700_000_000_001.5, "durationMs": 0.0, "status": "unset", "statusMessage": null,
                "attributes": [["db.user", "app"], ["server.port", "5432"], ["ratio", "0.5"], ["cached", "false"], ["db.password", MASK],
                    ["url", "postgres://••••@db/app"], ["hosts", "[a, b]"], ["none", ""], ["map", "{k: 1}"]],
                "links": [{ "traceId": T3, "spanId": "6666666666666666" }], "events": [], "inProgress": true,
            }])
        );

        // The same span, finished, among others of its trace.
        let send_all = || post(port, "/v1/traces", &[("content-type", "application/x-protobuf")], sample().encode_to_vec()).0;
        assert_eq!(send_all(), 200);
        let spans = state.spans_for(&[T1.into()]);
        assert_eq!(names(&spans), ["POST /orders", "SELECT orders", "orders publish", "orders process", "reserve"]);
        assert_eq!((spans[1].duration_ms, spans[1].in_progress, spans[1].attributes.len()), (5.25, false, 3));
        assert!(serde_json::to_value(&spans[1]).unwrap().get("inProgress").is_none());
        assert_eq!(state.status().spans, 6);

        // The two are sent apart, so a start can also be the last to arrive.
        assert_eq!(post_starts(port, begin(T1, ID, "web", serde_json::json!({}))), 200);
        assert_eq!(serde_json::to_value(state.spans_for(&[T1.into()])).unwrap(), serde_json::to_value(&spans).unwrap());
        assert_eq!(state.status().spans, 6);
    }

    #[test]
    fn starts_are_taken_under_the_same_rules_as_traces() {
        let (state, port) = start(&[0]);
        let port = port.unwrap();
        let ok = begin(T1, ID, "web", serde_json::json!({}));
        let zip = |bytes: &[u8]| {
            let mut gz = GzEncoder::new(Vec::new(), Compression::default());
            gz.write_all(bytes).unwrap();
            gz.finish().unwrap()
        };
        let send = |headers: &[(&str, &str)], body: Vec<u8>| post(port, "/v1/auxin/start", headers, body).0;
        assert_eq!(send(&[JSON, ("origin", "https://evil.example")], ok.to_string().into()), 403);
        assert_eq!(send(&[("content-type", "text/plain")], ok.to_string().into()), 415);
        assert_eq!(send(&[("content-type", "application/x-protobuf")], ok.to_string().into()), 415);
        assert_eq!(send(&[JSON, ("content-encoding", "gzip")], zip(&vec![b' '; MAX_BODY + 1])), 413);
        assert_eq!(send(&[JSON], b"{\"traceId\":5}".to_vec()), 400);

        let bad = [
            serde_json::json!({ "traceId": "5b8e" }),
            serde_json::json!({ "traceId": "0".repeat(32) }),
            serde_json::json!({ "spanId": "zzzzzzzzzzzzzzzz" }),
            serde_json::json!({ "spanId": "" }),
            serde_json::json!({ "parentSpanId": "123" }),
            serde_json::json!({ "links": [{ "traceId": T2, "spanId": T2 }] }),
            serde_json::json!({ "startMs": null }),
            serde_json::json!({ "pid": -1 }),
        ];
        for more in bad {
            // One bad start spoils the batch, as one bad span does.
            assert_eq!(post_starts(port, serde_json::json!([ok, begin(T1, "3333333333333333", "web", more.clone())])), 400, "{more}");
        }
        assert_eq!(state.status().spans, 0);

        // An id that isn't there, a kind nobody knows and no service are fine, as in an export.
        let bare = serde_json::json!({ "traceId": T1, "spanId": "4444444444444444", "parentSpanId": "", "name": "bare", "kind": "odd", "startMs": 5 });
        assert_eq!(send(&[JSON, ("content-encoding", "gzip")], zip(serde_json::json!([ok, bare]).to_string().as_bytes())), 200);
        let spans = state.spans_for(&[T1.into()]);
        assert_eq!((spans.len(), spans[0].parent_span_id.as_deref(), spans[0].kind, spans[0].service.as_str()), (2, None, "unspecified", "unknown"));
    }

    #[test]
    fn starts_count_toward_the_limits_and_replacing_one_keeps_the_totals_right() {
        let span = |i: usize, trace: usize, links: &[usize], in_progress: bool| {
            let attributes = vec![("k".to_string(), "x".repeat(if in_progress { 10 } else { 500 }))];
            Span { span_id: format!("{i:016x}"), in_progress, pid: in_progress.then_some(GONE), attributes, ..linked(trace, links) }
        };
        let links = |state: &OtelState| {
            let g = state.0.lock().unwrap();
            let mut all: Vec<_> = g.linked_from.iter().flat_map(|(to, from)| from.iter().map(|f| (f.clone(), to.clone()))).collect();
            all.sort();
            all
        };
        let state = OtelState::default();
        state.insert_new(vec![span(1, 1, &[7, 8], true), span(2, 1, &[8], true), span(3, 2, &[1], true)]);
        let begun = recount(&state);
        assert_eq!(state.status().spans, 3);
        // The end names a link the start didn't, and leaves out two, one of which another span still has.
        state.insert_new(vec![span(1, 1, &[9], false)]);
        assert!(recount(&state) > begun);
        assert_eq!(state.status().spans, 3);
        assert_eq!(links(&state), [(tid(1), tid(8)), (tid(1), tid(9)), (tid(2), tid(1))]);
        assert_eq!(traces_for(&state, 1), [1, 1, 2]);
        state.end_orphans();
        assert!(state.spans_for(&[tid(2)]).iter().all(|s| !s.in_progress));
        recount(&state);

        // Starts alone fill the store too, and the oldest trace goes first.
        state.insert_new((0..MAX_SPANS).map(|i| span(i, 1000 + i / 10, &[1], true)).collect());
        assert_eq!(state.status().spans, MAX_SPANS);
        assert!(state.spans_for(&[tid(9)]).is_empty());
        recount(&state);

        // Ends that are bigger than their starts make room for themselves.
        let state = OtelState::default();
        let big = |i: usize, in_progress: bool| Span {
            attributes: vec![("k".into(), "x".repeat(if in_progress { 1 } else { 1024 * 1024 }))],
            ..span(i, i, &[], in_progress)
        };
        state.insert_new((0..100).map(|i| big(i, true)).collect());
        state.insert_new((0..100).map(|i| big(i, false)).collect());
        assert!((MAX_BYTES - 2 * 1024 * 1024..=MAX_BYTES).contains(&recount(&state)));
    }

    #[test]
    fn the_revision_says_when_there_is_something_new_to_read() {
        let state = OtelState::default();
        let at = |i: usize, trace: usize, links: &[usize]| Span { span_id: format!("{i:016x}"), ..linked(trace, links) };
        let mut last = state.revision(&[tid(1)]);
        let mut is_new = |state: &OtelState| {
            let now = state.revision(&[tid(1).to_uppercase()]);
            std::mem::replace(&mut last, now) != now
        };
        assert!(!is_new(&state), "nothing has come yet");
        state.insert_new(vec![Span { in_progress: true, ..at(1, 1, &[5]) }]);
        assert!(is_new(&state) && !is_new(&state));
        // Its end, or the lack of one.
        state.insert_new(vec![at(1, 1, &[5])]);
        assert!(is_new(&state) && !is_new(&state));
        state.insert_new(vec![Span { in_progress: true, pid: Some(GONE), ..at(2, 1, &[]) }]);
        assert!(is_new(&state) && !is_new(&state));
        state.end_orphans();
        assert!(is_new(&state) && !is_new(&state));

        // What other requests do makes no difference, until it turns out to belong to this one.
        state.insert_new(vec![at(1, 3, &[2]), at(1, 4, &[])]);
        assert!(!is_new(&state));
        state.insert_new(vec![at(1, 2, &[1])]);
        assert!(is_new(&state) && traces_for(&state, 1) == [1, 1, 2, 3]);
        state.insert_new(vec![at(2, 4, &[]), Span { in_progress: true, ..at(1, 2, &[1]) }]);
        assert!(!is_new(&state));
        for more in [at(2, 3, &[]), at(1, 5, &[])] {
            state.insert_new(vec![more]);
            assert!(is_new(&state) && !is_new(&state), "in a trace further on, and in the one it came from");
        }
    }

    /// The number of a process that can't exist: systems give out far smaller ones.
    const GONE: u32 = i32::MAX as u32;

    #[test]
    fn a_program_that_is_gone_ends_what_it_had_begun() {
        let begun = UNIX_EPOCH.elapsed().unwrap().as_secs_f64() * 1000.0 - 250.0;
        let (state, port) = start(&[0]);
        let port = port.unwrap();
        let find = |id: &str| state.spans_for(&[T1.into()]).into_iter().find(|s| s.span_id == id).unwrap();
        // All of one name, as when a service and its worker share it.
        let by = |id: &str, pid: Option<u32>| begin(T1, id, "shop", serde_json::json!({ "startMs": begun, "pid": pid }));
        let (running, unknown) = ("3333333333333333", "4444444444444444");
        assert_eq!(post_starts(port, serde_json::json!([by(ID, Some(GONE)), by(running, Some(std::process::id())), by(unknown, None)])), 200);
        state.end_orphans();
        let s = find(ID);
        assert_eq!((s.in_progress, s.status, s.status_message.as_deref()), (false, "error", Some("The service stopped before this finished")));
        assert!((250.0..5000.0).contains(&s.duration_ms), "until it stopped: {}", s.duration_ms);
        assert!(find(running).in_progress && find(unknown).in_progress, "the others go on");

        // Sent just before it ended, and read only now.
        let late = "5555555555555555";
        assert_eq!(post_starts(port, serde_json::json!([by(late, Some(GONE)), by(ID, Some(GONE))])), 200);
        state.end_orphans();
        assert_eq!((find(late).status, find(ID).duration_ms), ("error", s.duration_ms));

        // It did finish the first one, and said so on its way out.
        let done = pspan(T1, ID, "", "job", span::SpanKind::Internal, 0, 40_000, vec![]);
        state.insert_new(flatten(ExportTraceServiceRequest { resource_spans: vec![resource(Some("shop"), vec![done])] }));
        assert_eq!((find(ID).duration_ms, find(ID).status, find(ID).status_message), (40.0, "unset", None));
        recount(&state);
        assert_eq!(state.0.lock().unwrap().processes, HashSet::from([std::process::id()]));
    }

    /// Two services instrumented by the real OpenTelemetry Node SDK (fixtures/otel, `npm ci` there first)
    /// export to a real receiver: the request's trace has both services' spans, parent and child, and the
    /// worker's consumer trace comes along through its link to the api's producer span.
    #[test]
    #[ignore]
    fn real_node_sdk_spans() {
        use std::io::BufRead;
        use std::process::{Command, Stdio};
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures/otel");
        let (state, port) = start(&[0]);
        let port = port.unwrap();
        let free = || std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let (api_port, worker_port) = (free(), free());
        let spawn = |script: &str, name: &str, own: u16| {
            let mut child = Command::new("node")
                .args(["--require", "@opentelemetry/auto-instrumentations-node/register", script])
                .current_dir(&dir)
                .env("PORT", own.to_string())
                .env("WORKER_PORT", worker_port.to_string())
                .env("OTEL_EXPORTER_OTLP_ENDPOINT", format!("http://127.0.0.1:{port}"))
                .env("OTEL_EXPORTER_OTLP_PROTOCOL", "http/protobuf")
                .env("OTEL_SERVICE_NAME", name)
                .env("OTEL_BSP_SCHEDULE_DELAY", "100")
                .env("OTEL_METRICS_EXPORTER", "none")
                .env("OTEL_LOGS_EXPORTER", "none")
                .stdout(Stdio::piped())
                .spawn()
                .expect("node must be installed");
            let mut line = String::new();
            std::io::BufReader::new(child.stdout.take().unwrap()).read_line(&mut line).unwrap();
            assert!(line.contains("ready"), "{name}: {line}");
            child
        };
        let mut worker = spawn("worker.js", "worker", worker_port);
        let mut api = spawn("api.js", "api", api_port);

        let trace = "4bf92f3577b34da6a3ce929d0e0e4736";
        tauri::async_runtime::block_on(async {
            reqwest::Client::new()
                .get(format!("http://127.0.0.1:{api_port}/orders"))
                .header("traceparent", format!("00-{trace}-00f067aa0ba902b7-01"))
                .send()
                .await
                .unwrap();
        });
        let mut spans = Vec::new();
        for _ in 0..50 {
            spans = state.spans_for(&[trace.to_string()]);
            if spans.iter().any(|s| s.name == "orders process") && spans.iter().filter(|s| s.trace_id == trace).count() >= 4 {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        for child in [&mut api, &mut worker] {
            let _ = child.kill();
            let _ = child.wait();
        }

        let api_server = spans.iter().find(|s| s.trace_id == trace && s.service == "api" && s.kind == "server").expect("api's server span");
        assert_eq!(api_server.parent_span_id.as_deref(), Some("00f067aa0ba902b7"), "continues the trace Auxin started");
        assert_eq!(api_server.scope, "@opentelemetry/instrumentation-http");
        let work = spans.iter().find(|s| s.service == "worker" && s.kind == "server" && s.trace_id == trace).expect("worker's server span in the same trace");
        let parent = spans.iter().find(|s| Some(&s.span_id) == work.parent_span_id.as_ref()).expect("its parent arrived too");
        assert_eq!(parent.service, "api", "the worker's span is a child of an api span");
        let publish = spans.iter().find(|s| s.name == "orders publish").expect("producer span");
        let consume = spans.iter().find(|s| s.name == "orders process").expect("consumer span, found through its link");
        assert_ne!(consume.trace_id, trace);
        assert_eq!(consume.links[0].span_id, publish.span_id);
        assert!(api_server.duration_ms > 0.0 && api_server.start_ms > 1.7e12);
        // In the list, the request stands for the worker's trace too, and says what was asked for.
        let recent = state.recent(10);
        assert_eq!(recent.iter().map(|t| (t.trace_id.as_str(), t.root_name.as_str())).collect::<Vec<_>>(), [(trace, "GET /orders")], "{recent:?}");
    }

    /// The receiver for fixtures/journey/capture.mjs. It says its port, then answers each line it reads:
    /// a trace id with the spans of that request, and `recent` with the latest traces, both as the app gets them.
    #[test]
    #[ignore]
    fn receiver_for_captures() {
        use std::io::IsTerminal as _;
        let stdin = std::io::stdin();
        if stdin.is_terminal() {
            return; // Run by hand, there is nobody to ask.
        }
        let (state, port) = start(&[0]);
        println!("receiver {}", port.unwrap());
        for line in stdin.lines() {
            let line = line.unwrap();
            let answer = if line == "recent" { serde_json::to_string(&state.recent(1000)) } else { serde_json::to_string(&state.spans_for(&[line])) };
            println!("answer {}", answer.unwrap());
        }
    }
}
