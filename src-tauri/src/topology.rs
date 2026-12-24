//! Topology discovery: finds infrastructure (databases, caches, queues, external APIs, compose / k8s
//! workloads without a folder) and the edges between the project's services and it, from
//! docker-compose files, `.env` files, Kubernetes manifests, config files and (opt-in) source code.
//! Every edge carries redacted `<path>:<line>  <snippet>` evidence.

use crate::deps;
use serde::{Deserialize, Serialize};
use serde_yaml_ng::Value;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::hash::Hash;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceRef {
    /// Folder path relative to the root (`api-gateway`, `apps/web`), `.` for the root itself.
    pub key: String,
    /// Absolute folder.
    pub path: String,
    pub port: Option<u16>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Discovery {
    /// Only nodes that are not one of the given services.
    pub nodes: Vec<Node>,
    pub edges: Vec<Edge>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Node {
    pub key: String,
    /// "service" | "database" | "cache" | "queue" | "external"
    pub kind: String,
    pub label: String,
    /// "postgres", "redis", "rabbitmq", …
    pub tech: Option<String>,
    /// "localhost:5432"
    pub endpoint: Option<String>,
    /// Every port compose publishes on this machine. The endpoint has the first, which may be the admin page's.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub ports: Vec<u16>,
    /// Its `container_name`, by which other containers can reach it too.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub container_name: Option<String>,
    pub evidence: Vec<Evidence>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Edge {
    /// Node or service key.
    pub from: String,
    pub to: String,
    /// "http" | "database" | "cache" | "queue" | "other"
    pub kind: String,
    pub evidence: Vec<Evidence>,
    /// For a server on this machine: `to` with each name that files give the machine (`postgres@127.0.0.1:5432`).
    /// These used to be the keys, so `.auxin/topology.json` can still have them.
    #[serde(skip_serializing_if = "BTreeSet::is_empty")]
    pub written: BTreeSet<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Evidence {
    /// "compose" | "env" | "config" | "k8s" | "code"
    pub source: String,
    /// "declared" | "inferred"
    pub confidence: String,
    /// `<path relative to root>:<line>  <redacted snippet>`
    pub detail: String,
}

const MAX_EVIDENCE: usize = 5;
const MAX_YAML_FILES: usize = 2_000;
const MAX_K8S_DEPTH: usize = 4;

/// Image name prefix (last path segment, no tag) → (kind, tech).
const IMAGES: &[(&str, &str, &str)] = &[
    ("postgres", "database", "postgres"),
    ("postgis", "database", "postgres"),
    ("timescale", "database", "postgres"),
    ("mysql", "database", "mysql"),
    ("mariadb", "database", "mysql"),
    ("mongo", "database", "mongodb"),
    ("redis", "cache", "redis"),
    ("valkey", "cache", "redis"),
    ("keydb", "cache", "redis"),
    ("memcached", "cache", "memcached"),
    ("rabbitmq", "queue", "rabbitmq"),
    ("kafka", "queue", "kafka"),
    ("cp-kafka", "queue", "kafka"),
    ("redpanda", "queue", "kafka"),
    ("nats", "queue", "nats"),
    ("elasticsearch", "database", "elasticsearch"),
    ("opensearch", "database", "elasticsearch"),
    ("localstack", "external", "aws"),
    ("minio", "external", "s3"),
];

/// URL scheme → (kind, tech, default port).
const SCHEMES: &[(&str, &str, &str, Option<u16>)] = &[
    ("postgres", "database", "postgres", Some(5432)),
    ("postgresql", "database", "postgres", Some(5432)),
    ("mysql", "database", "mysql", Some(3306)),
    ("mariadb", "database", "mysql", Some(3306)),
    ("mongodb", "database", "mongodb", Some(27017)),
    ("mongodb+srv", "database", "mongodb", None),
    ("redis", "cache", "redis", Some(6379)),
    ("rediss", "cache", "redis", Some(6379)),
    ("amqp", "queue", "rabbitmq", Some(5672)),
    ("amqps", "queue", "rabbitmq", Some(5671)),
    ("nats", "queue", "nats", Some(4222)),
    ("kafka", "queue", "kafka", Some(9092)),
];
const KAFKA: (&str, &str, &str, Option<u16>) = ("kafka", "queue", "kafka", Some(9092));

const SECRET_WORDS: &[&str] = &["PASSWORD", "PASSWD", "PASSPHRASE", "SECRET", "TOKEN", "APIKEY", "ACCESSKEY", "PRIVATEKEY", "CREDENTIAL", "AUTHORIZATION"];
pub(crate) const MASK: &str = "••••••";

pub fn discover(root: &Path, services: &[ServiceRef], code_scan: bool) -> Discovery {
    let mut g = Graph {
        root,
        services,
        canon: services.iter().map(|s| fs::canonicalize(&s.path).ok()).collect(),
        nodes: BTreeMap::new(),
        edges: BTreeMap::new(),
        written: BTreeMap::new(),
        names: HashMap::new(),
        container_names: HashMap::new(),
        ports: HashMap::new(),
    };
    g.compose();
    g.k8s();
    g.env_files();
    g.service_edges(code_scan);
    g.finish()
}

struct Graph<'a> {
    root: &'a Path,
    services: &'a [ServiceRef],
    /// Canonical service folders, for compose `build` contexts.
    canon: Vec<Option<PathBuf>>,
    nodes: BTreeMap<String, Node>,
    edges: BTreeMap<(String, String), Vec<Evidence>>,
    /// See `Edge`.
    written: BTreeMap<(String, String), BTreeSet<String>>,
    /// Lowercase compose / k8s name → node or service key.
    names: HashMap<String, String>,
    /// Lowercase `container_name` → node or service key. None when two have it, so nothing says which is meant.
    container_names: HashMap<String, Option<String>>,
    /// Published host port → compose node key. None like above.
    ports: HashMap<u16, Option<String>>,
}

impl Graph<'_> {
    fn is_service(&self, key: &str) -> bool {
        self.services.iter().any(|s| s.key == key)
    }

    /// The service whose folder is called `name`.
    fn service_named(&self, name: &str) -> Option<&str> {
        self.services.iter().find(|s| Path::new(&s.path).file_name().is_some_and(|f| f.eq_ignore_ascii_case(name))).map(|s| s.key.as_str())
    }

    /// The node or service another container reaches by `host`. A name of its own wins over a `container_name`.
    fn named(&self, host: &str) -> Option<&String> {
        self.names.get(host).or_else(|| self.container_names.get(host)?.as_ref())
    }

    fn node(&mut self, key: &str, kind: &str, label: &str, tech: Option<&str>, endpoint: Option<String>, ev: Evidence) {
        let n = self.nodes.entry(key.to_string()).or_insert_with(|| Node {
            key: key.into(),
            kind: kind.into(),
            label: label.into(),
            tech: None,
            endpoint: None,
            ports: Vec::new(),
            container_name: None,
            evidence: Vec::new(),
        });
        if n.kind == "service" {
            n.kind = kind.into();
        }
        n.tech = n.tech.take().or(tech.map(String::from));
        n.endpoint = n.endpoint.take().or(endpoint);
        push_evidence(&mut n.evidence, ev);
    }

    fn edge(&mut self, from: &str, to: &str, ev: Evidence) {
        if from != to {
            push_evidence(self.edges.entry((from.to_string(), to.to_string())).or_default(), ev);
        }
    }

    fn finish(self) -> Discovery {
        let Graph { services, mut nodes, edges, mut written, .. } = self;
        nodes.retain(|k, _| !services.iter().any(|s| &s.key == k));
        let known = |k: &str| nodes.contains_key(k) || services.iter().any(|s| s.key == k);
        let edges = edges
            .into_iter()
            .filter(|((from, to), _)| known(from) && known(to))
            .map(|((from, to), evidence)| {
                let written = written.remove(&(from.clone(), to.clone())).unwrap_or_default();
                let kind = nodes.get(&to).map(|n| n.kind.as_str()).filter(|k| matches!(*k, "database" | "cache" | "queue")).unwrap_or("http");
                Edge { from, to, kind: kind.into(), evidence, written }
            })
            .collect();
        Discovery { nodes: nodes.into_values().collect(), edges }
    }

    // ---- docker-compose ----

    fn compose(&mut self) {
        let mut files = Vec::new();
        for dir in std::iter::once(self.root.to_path_buf()).chain(self.services.iter().map(|s| PathBuf::from(&s.path))) {
            let Ok(entries) = fs::read_dir(&dir) else { continue };
            for e in entries.flatten() {
                if deps::is_compose_file(&e.path()) && e.path().is_file() {
                    files.push(e.path());
                }
            }
        }
        files.sort();
        files.dedup();
        // (rel, dir, text, services, compose name → key). Identities first so edges can cross files.
        let mut parsed = Vec::new();
        // Key → folders that define it → its `container_name`s there.
        let mut containers: BTreeMap<String, BTreeMap<PathBuf, BTreeSet<String>>> = BTreeMap::new();
        for path in files {
            let Some(text) = read_text(&path) else { continue };
            let Ok(mut doc) = serde_yaml_ng::from_str::<Value>(&text) else { continue };
            let _ = doc.apply_merge();
            let Some(svcs) = doc.get("services").and_then(Value::as_mapping).cloned() else { continue };
            let rel = deps::rel_path(self.root, &path);
            let dir = path.parent().unwrap_or(self.root).to_path_buf();
            let mut local = HashMap::new();
            for (name, def) in &svcs {
                let Some(name) = name.as_str() else { continue };
                let key = self.compose_identity(&dir, name, def);
                self.names.entry(name.to_lowercase()).or_insert_with(|| key.clone());
                local.insert(name.to_lowercase(), key.clone());
                let container_name = def.get("container_name").and_then(Value::as_str).map(str::to_lowercase);
                containers.entry(key.clone()).or_default().entry(dir.clone()).or_default().extend(container_name);
                if self.is_service(&key) {
                    continue;
                }
                let header = header_line(&text, name);
                let image = def.get("image").and_then(Value::as_str);
                let (kind, tech) = image.and_then(image_tech).map_or(("service", None), |(k, t)| (k, Some(t)));
                let ports: Vec<u16> = def.get("ports").and_then(Value::as_sequence).into_iter().flatten().filter_map(host_port).collect();
                for p in &ports {
                    claim(&mut self.ports, *p, &key);
                }
                let line = image.and_then(|i| line_of(&text, header, i)).unwrap_or(header);
                self.node(&key, kind, name, tech, ports.first().map(|p| format!("localhost:{p}")), ev("compose", true, &rel, &text, line));
                if let Some(n) = self.nodes.get_mut(&key) {
                    n.ports.extend(ports);
                }
            }
            parsed.push((rel, text, svcs, local));
        }
        for (key, folders) in containers {
            let mut names = folders.into_values();
            let mut own = names.next().unwrap_or_default();
            if self.is_service(&key) {
                own.extend(names.flatten());
            } else if own.len() != 1 || names.any(|n| n != own) {
                // Services with one name in two folders share a node, but they are two containers.
                continue;
            }
            for name in &own {
                claim(&mut self.container_names, name.clone(), &key);
            }
            if let Some(n) = self.nodes.get_mut(&key) {
                n.container_name = own.pop_first();
            }
        }
        for (rel, text, svcs, local) in &parsed {
            let resolve = |n: &str| local.get(&n.to_lowercase()).or_else(|| self.named(&n.to_lowercase())).cloned();
            let mut found = Vec::new();
            for (name, def) in svcs {
                let Some(name) = name.as_str() else { continue };
                let Some(from) = resolve(name) else { continue };
                let header = header_line(text, name);
                for field in ["depends_on", "links"] {
                    for target in compose_refs(def.get(field)) {
                        let Some(to) = resolve(target) else { continue };
                        let line = line_of(text, header, field).and_then(|l| line_of(text, l, target)).unwrap_or(header);
                        found.push((from.clone(), to, ev("compose", true, rel, text, line)));
                    }
                }
                for (key, value) in compose_env(def.get("environment")) {
                    let Some(to) = parse_target(value).and_then(|t| resolve(&t.host)) else { continue };
                    let line = line_of(text, header, key).unwrap_or(header);
                    found.push((from.clone(), to, ev("compose", false, rel, text, line)));
                }
            }
            for (from, to, e) in found {
                self.edge(&from, &to, e);
            }
        }
    }

    /// `build` context that is a given service folder → its key; else a service named like the
    /// compose service → its key; else the compose name.
    fn compose_identity(&self, dir: &Path, name: &str, def: &Value) -> String {
        let ctx = match def.get("build") {
            Some(Value::String(s)) => Some(s.as_str()),
            Some(b) => b.get("context").and_then(Value::as_str),
            None => None,
        };
        if let Some(abs) = ctx.and_then(|c| fs::canonicalize(dir.join(c)).ok())
            && let Some(i) = self.canon.iter().position(|c| c.as_ref() == Some(&abs))
        {
            return self.services[i].key.clone();
        }
        self.service_named(name).unwrap_or(name).to_string()
    }

    // ---- Kubernetes ----

    fn k8s(&mut self) {
        let mut files = Vec::new();
        yaml_files(self.root, 0, &mut files);
        // (rel, text, doc) for Service / Deployment / StatefulSet / DaemonSet documents.
        let mut docs = Vec::new();
        for path in files {
            let Some(text) = read_text(&path) else { continue };
            // `{{` = Helm template, not valid YAML until rendered.
            if text.contains("{{") || !text.contains("apiVersion") {
                continue;
            }
            let rel = deps::rel_path(self.root, &path);
            for doc in serde_yaml_ng::Deserializer::from_str(&text) {
                let Ok(v) = Value::deserialize(doc) else { break };
                let kind = v.get("kind").and_then(Value::as_str).unwrap_or("");
                if v.get("apiVersion").is_some() && ["Service", "Deployment", "StatefulSet", "DaemonSet"].contains(&kind) {
                    docs.push((rel.clone(), text.clone(), v));
                }
            }
        }
        let mut k8s_names: HashMap<String, String> = HashMap::new();
        for (rel, text, v) in &docs {
            let Some(name) = v.get("metadata").and_then(|m| m.get("name")).and_then(Value::as_str) else { continue };
            let key = self.service_named(name).unwrap_or(name).to_string();
            self.names.entry(name.to_lowercase()).or_insert_with(|| key.clone());
            k8s_names.insert(name.to_lowercase(), key.clone());
            if self.is_service(&key) {
                continue;
            }
            let tech = containers(v).find_map(|c| c.get("image").and_then(Value::as_str).and_then(image_tech));
            let (kind, tech) = tech.map_or(("service", None), |(k, t)| (k, Some(t)));
            let line = line_of(text, 0, &format!("name: {name}")).unwrap_or(0);
            self.node(&key, kind, name, tech, None, ev("k8s", true, rel, text, line));
        }
        for (rel, text, v) in &docs {
            let Some(from) = v.get("metadata").and_then(|m| m.get("name")).and_then(Value::as_str).and_then(|n| k8s_names.get(&n.to_lowercase())) else {
                continue;
            };
            let from = from.clone();
            for env in containers(v).filter_map(|c| c.get("env").and_then(Value::as_sequence)).flatten() {
                let Some(value) = env.get("value").and_then(Value::as_str) else { continue };
                let host = parse_target(value).map(|t| t.host).unwrap_or_else(|| value.trim().to_lowercase());
                let Some(to) = k8s_service_name(&host).and_then(|n| k8s_names.get(n)).cloned() else { continue };
                let line = line_of(text, 0, value).unwrap_or(0);
                self.edge(&from, &to, ev("k8s", false, rel, text, line));
            }
        }
    }

    // ---- .env files ----

    fn env_files(&mut self) {
        for svc in self.services {
            let Ok(entries) = fs::read_dir(&svc.path) else { continue };
            let mut files: Vec<PathBuf> = entries
                .flatten()
                .filter(|e| {
                    let n = e.file_name().to_string_lossy().to_string();
                    (n == ".env" || n.starts_with(".env.")) && e.path().is_file()
                })
                .map(|e| e.path())
                .collect();
            files.sort();
            for path in files {
                let Some(text) = read_text(&path) else { continue };
                let rel = deps::rel_path(self.root, &path);
                for (i, line) in text.lines().enumerate() {
                    let t = line.trim().trim_start_matches("export ").trim_start();
                    if t.starts_with('#') {
                        continue;
                    }
                    let Some((key, value)) = t.split_once('=') else { continue };
                    let value = value.trim().trim_matches(['"', '\'']);
                    self.env_value(&svc.key, key, value, ev("env", false, &rel, &text, i));
                }
            }
        }
    }

    fn env_value(&mut self, from: &str, key: &str, value: &str, e: Evidence) {
        let Some(t) = parse_target(value) else { return };
        if is_only_a_name(&t.host) {
            return;
        }
        let infra = match t.scheme.as_deref() {
            Some(s) => SCHEMES.iter().find(|(name, ..)| *name == s).copied(),
            None if is_broker_list(key) => Some(KAFKA),
            None => None,
        };
        let local = deps::LOCAL_HOSTS.contains(&t.host.as_str());
        let host = if local { "localhost" } else { &t.host };
        if let Some((_, kind, tech, default_port)) = infra {
            let port = t.port.or(default_port);
            let known = self.named(&t.host).or_else(|| self.ports.get(&port.filter(|_| local)?)?.as_ref());
            let to = match known {
                Some(k) => k.clone(),
                None => {
                    let at = |host: &str| port.map_or(host.to_string(), |p| format!("{host}:{p}"));
                    let endpoint = at(host);
                    let key = format!("{tech}@{endpoint}");
                    if local {
                        self.written.entry((from.into(), key.clone())).or_default().insert(format!("{tech}@{}", at(&t.host)));
                    }
                    self.node(&key, kind, tech, Some(tech), Some(endpoint), e.clone());
                    key
                }
            };
            self.edge(from, &to, e);
        } else if matches!(t.scheme.as_deref(), Some("http" | "https")) {
            // Local services by port are deps' job; compose names (which may build a service under
            // another name) and public hosts are ours.
            if let Some(to) = self.named(&t.host).cloned() {
                self.edge(from, &to, e);
            } else if !local && is_public_host(&t.host) {
                let key = format!("ext:{}", t.host);
                self.node(&key, "external", &t.host, None, None, e.clone());
                self.edge(from, &key, e);
            }
        }
    }

    // ---- config files, and service → service (deps.rs) ----

    /// What a config file says is used, found as in a `.env` file.
    fn config_file(&mut self, file: &deps::ConfigFile) {
        let lines: Vec<&str> = file.text.lines().collect();
        // By line, because a file can have all of its values on one.
        let mut details = HashMap::new();
        let mut last_key = String::new();
        for s in file.settings() {
            let value = with_defaults(&s.value);
            let Some(t) = parse_target(&value) else { continue };
            let is_link = matches!(t.scheme.as_deref(), Some("http" | "https")) && is_public_host(&t.host) && !file.can_be_api(&s.key);
            // Several brokers are one Kafka, which goes by the first.
            let is_next_broker = t.scheme.is_none() && s.key == last_key;
            if !is_link && !is_next_broker {
                let detail = details.entry(s.line).or_insert_with(|| format!("{}:{}  {}", file.rel, s.line + 1, deps::snippet(lines[s.line])));
                let e = Evidence { source: "config".into(), confidence: "inferred".into(), detail: detail.clone() };
                self.env_value(file.service, &s.key, &value, e);
            }
            last_key = s.key;
        }
    }

    fn service_edges(&mut self, code_scan: bool) {
        let infos: Vec<deps::ServiceInfo> =
            self.services.iter().map(|s| deps::ServiceInfo { alias: s.key.clone(), path: s.path.clone(), port: s.port }).collect();
        for d in deps::scan_dependencies(self.root, &infos, code_scan, &mut |file| self.config_file(&file)) {
            for detail in &d.evidence {
                let e = Evidence { source: d.source.clone(), confidence: "inferred".into(), detail: redact(detail) };
                self.edge(&d.from, &d.to, e);
            }
        }
    }
}

/// Notes that `key` has this name or port. When another key has it too, it's neither's.
fn claim<T: Eq + Hash>(owners: &mut HashMap<T, Option<String>>, name: T, key: &str) {
    owners.entry(name).and_modify(|k| *k = k.take().filter(|k| k == key)).or_insert_with(|| Some(key.into()));
}

fn push_evidence(list: &mut Vec<Evidence>, e: Evidence) {
    if list.len() < MAX_EVIDENCE && !list.iter().any(|x| x.detail == e.detail) {
        list.push(e);
    }
}

/// Evidence for 0-based line `line` of `text`.
fn ev(source: &str, declared: bool, rel: &str, text: &str, line: usize) -> Evidence {
    Evidence {
        source: source.into(),
        confidence: if declared { "declared" } else { "inferred" }.into(),
        detail: format!("{rel}:{}  {}", line + 1, deps::snippet(text.lines().nth(line).unwrap_or(""))),
    }
}

/// 0-based index of the first line at or after `from` containing `needle`.
fn line_of(text: &str, from: usize, needle: &str) -> Option<usize> {
    text.lines().enumerate().skip(from).find(|(_, l)| l.contains(needle)).map(|(i, _)| i)
}

/// The least-indented `name:` line (the service definition, not a `depends_on` map key).
fn header_line(text: &str, name: &str) -> usize {
    let headers = [format!("{name}:"), format!("\"{name}\":"), format!("'{name}':")];
    text.lines().enumerate().filter(|(_, l)| headers.iter().any(|h| l.trim() == h)).min_by_key(|(_, l)| l.len() - l.trim_start().len()).map_or(0, |(i, _)| i)
}

fn is_yaml(lower_name: &str) -> bool {
    lower_name.ends_with(".yml") || lower_name.ends_with(".yaml")
}

/// Text of a small, non-binary file.
fn read_text(path: &Path) -> Option<String> {
    if fs::metadata(path).ok()?.len() > deps::MAX_FILE_BYTES {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    if bytes[..bytes.len().min(deps::BINARY_PROBE)].contains(&0) {
        return None;
    }
    String::from_utf8(bytes).ok()
}

/// `postgres:16`, `docker.io/bitnami/kafka:3@sha256:…` → (kind, tech).
fn image_tech(image: &str) -> Option<(&'static str, &'static str)> {
    let last = image.split('@').next()?.rsplit('/').next()?.split(':').next()?.to_lowercase();
    IMAGES.iter().find(|(prefix, ..)| last.starts_with(prefix)).map(|(_, kind, tech)| (*kind, *tech))
}

/// Host side of one compose `ports` entry: `"5432:5432"`, `5432`, `"127.0.0.1:80:80/tcp"`, `{published: 5432}`.
fn host_port(v: &Value) -> Option<u16> {
    match v {
        Value::Number(n) => n.as_u64()?.try_into().ok(),
        Value::String(s) => {
            let parts: Vec<&str> = s.split('/').next()?.split(':').collect();
            let host = if parts.len() > 2 { parts[parts.len() - 2] } else { parts[0] };
            host.split('-').next()?.trim().parse().ok()
        }
        Value::Mapping(_) => host_port(v.get("published").or_else(|| v.get("target"))?),
        _ => None,
    }
}

/// Target names of `depends_on` / `links` (list or map form; `links: [db:alias]`).
fn compose_refs(v: Option<&Value>) -> Vec<&str> {
    match v {
        Some(Value::Sequence(s)) => s.iter().filter_map(Value::as_str).map(|t| t.split(':').next().unwrap_or(t)).collect(),
        Some(Value::Mapping(m)) => m.keys().filter_map(Value::as_str).collect(),
        _ => Vec::new(),
    }
}

/// `environment` as (key, string value) pairs, list (`K=V`) or map form.
fn compose_env(v: Option<&Value>) -> Vec<(&str, &str)> {
    match v {
        Some(Value::Sequence(s)) => s.iter().filter_map(Value::as_str).filter_map(|kv| kv.split_once('=')).collect(),
        Some(Value::Mapping(m)) => m.iter().filter_map(|(k, v)| Some((k.as_str()?, v.as_str()?))).collect(),
        _ => Vec::new(),
    }
}

/// `spec.template.spec.containers` of a workload (empty for a Service).
fn containers(v: &Value) -> impl Iterator<Item = &Value> {
    v.get("spec")
        .and_then(|s| s.get("template"))
        .and_then(|t| t.get("spec"))
        .and_then(|s| s.get("containers"))
        .and_then(Value::as_sequence)
        .into_iter()
        .flatten()
}

/// `cache`, `cache.ns`, `cache.ns.svc(.cluster.local)` → `cache`.
fn k8s_service_name(host: &str) -> Option<&str> {
    let parts: Vec<&str> = host.split('.').collect();
    (parts.len() <= 2 || parts[2] == "svc").then_some(parts[0])
}

fn is_public_host(host: &str) -> bool {
    host.contains('.')
        && !host.bytes().all(|b| b.is_ascii_digit() || b == b'.')
        && ![".local", ".internal", ".localhost", ".svc", ".cluster.local", ".lan", ".test"].iter().any(|s| host.ends_with(s))
}

/// Whether nothing is called there: a domain reserved for examples, or one that schemas and namespaces go by. A container
/// can be called just `example`.
fn is_only_a_name(host: &str) -> bool {
    const DOMAINS: &[&str] = &["example.com", "example.org", "example.net", "w3.org", "json-schema.org", "schemastore.org", "xmlsoap.org"];
    let is_in = |domain: &&str| host.strip_suffix(*domain).is_some_and(|sub| sub.is_empty() || sub.ends_with('.'));
    host.ends_with(".example") || host.ends_with(".invalid") || DOMAINS.iter().any(is_in)
}

/// Whether a value under this key lists Kafka brokers: `KAFKA_BROKERS`, `spring.kafka.bootstrap-servers`, `BootstrapServers`.
fn is_broker_list(key: &str) -> bool {
    let k: String = key.chars().filter(char::is_ascii_alphanumeric).map(|c| c.to_ascii_uppercase()).collect();
    let is_other = ["MQTT", "RABBIT", "AMQP"].iter().any(|w| k.contains(w));
    k.contains("BOOTSTRAPSERVER") || (k.contains("KAFKA") && k.contains("BROKER")) || (k.ends_with("BROKERS") && !is_other)
}

/// `value` with the defaults of its placeholders in their place: `redis://localhost` for `redis://${HOST:localhost}`.
/// One without a default leaves a `$`, which no host has.
fn with_defaults(value: &str) -> String {
    let mut value = value.to_string();
    while let Some(at) = value.rfind("${") {
        let Some(len) = value[at..].find('}') else { break };
        let default = value[at + 2..at + len].split_once(':').map_or("$", |(_, d)| d.trim_start_matches('-')).to_string();
        value.replace_range(at..=at + len, &default);
    }
    value
}

/// One reference: `scheme://user@host:port/…`, also behind `jdbc:`, or bare `host:port`. Host and scheme lowercase.
struct Target {
    scheme: Option<String>,
    host: String,
    port: Option<u16>,
}

fn parse_target(value: &str) -> Option<Target> {
    let value = value.trim();
    let value = value.strip_prefix("jdbc:").or_else(|| value.strip_prefix("r2dbc:")).unwrap_or(value);
    let (scheme, rest) = match value.split_once("://") {
        Some((s, r)) => (Some(s), r),
        None => (None, value),
    };
    if scheme.is_some_and(|s| s.is_empty() || !s.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.'))) {
        return None;
    }
    let authority = rest.split(['/', '?', '#']).next()?;
    let authority = authority.rsplit_once('@').map_or(authority, |(_, h)| h);
    // Multi-host lists (`kafka1:9092,kafka2:9092`, mongo replica sets): the first one.
    let first = authority.split(',').next()?;
    let (host, port) = match first.rsplit_once(':') {
        Some((h, p)) => (h, Some(p.parse().ok()?)),
        None => (first, None),
    };
    if host.is_empty() || !host.bytes().all(deps::is_host_byte) || (scheme.is_none() && port.is_none()) {
        return None;
    }
    Some(Target { scheme: scheme.map(str::to_ascii_lowercase), host: host.to_ascii_lowercase(), port })
}

fn yaml_files(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    let mut entries: Vec<_> = entries.flatten().collect();
    entries.sort_by_key(|e| e.file_name());
    for e in entries {
        if out.len() >= MAX_YAML_FILES {
            return;
        }
        let path = e.path();
        let Ok(ft) = e.file_type() else { continue };
        let name = e.file_name().to_string_lossy().to_lowercase();
        if ft.is_dir() {
            let helm = name == "templates" && dir.parent().and_then(Path::file_name).is_some_and(|n| n == "charts");
            let skip = name.starts_with('.') || deps::SKIP_DIRS.contains(&name.as_str()) || helm || path.join("pyvenv.cfg").is_file();
            if depth < MAX_K8S_DEPTH && !skip {
                yaml_files(&path, depth + 1, out);
            }
        } else if ft.is_file() && is_yaml(&name) {
            out.push(path);
        }
    }
}

// ---- redaction ----

/// Masks credentials in an evidence snippet: URL userinfo (`postgres://u:p@h` → `postgres://••••@h`)
/// and the value of any secret-looking key (`DB_PASSWORD=x`, `"apiKey": "x"`, `?token=x` → `••••••`), also in JSON
/// inside a JSON text (`"{\"apiKey\":\"x\"}"`, or as .NET writes it, `"{\u0022apiKey\u0022:\u0022x\u0022}"`).
pub(crate) fn redact(s: &str) -> String {
    mask_secret_values(&strip_userinfo(s))
}

fn strip_userinfo(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find("://") {
        let (head, tail) = rest.split_at(i + 3);
        out.push_str(head);
        let end = tail.find(|c: char| matches!(c, '/' | '?' | '#' | '"' | '\'' | '`') || c.is_whitespace()).unwrap_or(tail.len());
        // The quotes that .NET writes, as in `quote_at`.
        let end = [r"\u0022", r"\u0027"].iter().filter_map(|quote| tail[..end].find(quote)).min().unwrap_or(end);
        match tail[..end].rfind('@') {
            Some(at) => {
                out.push_str("••••");
                rest = &tail[at..];
            }
            None => rest = tail,
        }
    }
    out.push_str(rest);
    out
}

pub(crate) fn is_secret_key(key: &str) -> bool {
    let k: String = key.to_ascii_uppercase().chars().filter(|c| !matches!(c, '_' | '-' | '.')).collect();
    SECRET_WORDS.iter().any(|w| k.contains(w))
}

fn mask_secret_values(s: &str) -> String {
    let b = s.as_bytes();
    let is_key_byte = |c: u8| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-' | b'.');
    let mut out = String::with_capacity(s.len());
    let (mut copied, mut i) = (0, 0);
    while i < b.len() {
        if !is_key_byte(b[i]) {
            i += 1;
            continue;
        }
        let start = i;
        while i < b.len() && is_key_byte(b[i]) {
            i += 1;
        }
        // `KEY=v`, `KEY: v`, `"KEY": "v"`, `\"KEY\": \"v\"`
        let mut j = quote_at(b, i).map_or(i, |(quote, escapes)| i + escapes + quote.len());
        while b.get(j) == Some(&b' ') {
            j += 1;
        }
        if !matches!(b.get(j), Some(b'=' | b':')) || !is_secret_key(&s[start..i]) {
            continue;
        }
        j += 1;
        while b.get(j) == Some(&b' ') {
            j += 1;
        }
        let (from, to) = match quote_at(b, j) {
            Some((quote, escapes)) => {
                let from = j + escapes + quote.len();
                (from, quoted_end(b, from, quote, escapes))
            }
            None => (j, unquoted_end(s, j)),
        };
        if to > from {
            out.push_str(&s[copied..from]);
            out.push_str(MASK);
            copied = to;
        }
        i = to.max(i);
    }
    out.push_str(&s[copied..]);
    out
}

/// The quote at `at`, and how many backslashes it has before it: `"`, or in JSON inside a JSON text `\"` or `\u0022`.
fn quote_at(b: &[u8], at: usize) -> Option<(&'static str, usize)> {
    let escapes = b[at..].iter().take_while(|&&c| c == b'\\').count();
    let quote = ["\"", "'", "u0022", "u0027"].into_iter().find(|quote| b[at + escapes..].starts_with(quote.as_bytes()))?;
    (quote.len() == 1 || escapes > 0).then_some((quote, escapes))
}

/// Where the text from `from` on ends, which began with this quote behind this many backslashes. A quote that belongs to
/// the text has another number of them, and each backslash that does is written as `own`.
fn quoted_end(b: &[u8], from: usize, quote: &str, escapes: usize) -> usize {
    // Each JSON text around it doubled the backslashes, and added one for a `"`. A `u0022` got no more once it was one, so
    // the lowest bit tells how often its last one was doubled.
    let last = if quote.len() == 1 { 1 } else { escapes.isolate_lowest_one() };
    let own = 2 * (escapes + last);
    let mut run = 0;
    for (i, &c) in b.iter().enumerate().skip(from) {
        if run % own == escapes && b[i..].starts_with(quote.as_bytes()) {
            return i - escapes;
        }
        run = if c == b'\\' { run + 1 } else { 0 };
    }
    b.len()
}

/// Where an unquoted value starting at `from` ends: at the end of the line or a
/// delimiter, or before a space that starts the next `key=` (so `Bearer abc` and
/// `two words` are masked whole, but `PASSWORD=x url=…` keeps `url=…`).
fn unquoted_end(s: &str, from: usize) -> usize {
    let is_delimiter = |c: char| matches!(c, '\n' | '\r' | ',' | '}' | ']' | '&' | ';' | '"' | '\'');
    let mut end = from;
    loop {
        // One search for whatever comes first. A line can be megabytes long and full of keys, so a search for something
        // that is far away would read the rest of the line again for each.
        let word = &s[end..];
        let word = &word[..word.find(|c: char| c.is_whitespace() || is_delimiter(c)).unwrap_or(word.len())];
        let k = word.find(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))).unwrap_or(word.len());
        // `key=…`, or `key:` on its own (`user:pass` and `https://…` are part of the value).
        let next_key = end > from && k > 0 && (word[k..].starts_with('=') || word[k..] == *":");
        if next_key {
            break;
        }
        end += word.len();
        match s[end..].chars().next() {
            Some(space) if !is_delimiter(space) => end += space.len_utf8(),
            _ => break,
        }
    }
    from + s[from..end].trim_end().len()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures/demo-stack")
    }

    fn svc(root: &Path, key: &str, port: Option<u16>) -> ServiceRef {
        let path = root.join(key);
        fs::create_dir_all(&path).unwrap();
        ServiceRef { key: key.into(), path: path.to_string_lossy().into(), port }
    }

    fn write(root: &Path, rel: &str, content: &str) {
        let p = root.join(rel);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, content).unwrap();
    }

    fn edge<'a>(d: &'a Discovery, from: &str, to: &str) -> &'a Edge {
        d.edges.iter().find(|e| e.from == from && e.to == to).unwrap_or_else(|| panic!("no edge {from} -> {to}: {:#?}", d.edges))
    }

    fn has(e: &Edge, source: &str, confidence: &str) -> bool {
        e.evidence.iter().any(|x| x.source == source && x.confidence == confidence)
    }

    fn demo(code_scan: bool) -> Discovery {
        let root = fixture();
        let services = vec![svc(&root, "api", Some(4000)), svc(&root, "worker", None)];
        discover(&root, &services, code_scan)
    }

    #[test]
    fn demo_stack_nodes_and_edges() {
        let d = demo(false);
        let keys: Vec<&str> = d.nodes.iter().map(|n| n.key.as_str()).collect();
        assert_eq!(keys, ["cache", "ext:api.stripe.com", "postgres", "rabbitmq"]);
        let node = |k: &str| d.nodes.iter().find(|n| n.key == k).unwrap();
        let pg = node("postgres");
        assert_eq!((pg.kind.as_str(), pg.tech.as_deref(), pg.endpoint.as_deref()), ("database", Some("postgres"), Some("localhost:5432")));
        let mq = node("rabbitmq");
        assert_eq!((mq.kind.as_str(), mq.tech.as_deref(), mq.endpoint.as_deref()), ("queue", Some("rabbitmq"), Some("localhost:5672")));
        let cache = node("cache");
        assert_eq!((cache.kind.as_str(), cache.tech.as_deref()), ("cache", Some("redis")));
        let ext = node("ext:api.stripe.com");
        assert_eq!((ext.kind.as_str(), ext.label.as_str()), ("external", "api.stripe.com"));

        let pairs: Vec<(&str, &str, &str)> = d.edges.iter().map(|e| (e.from.as_str(), e.to.as_str(), e.kind.as_str())).collect();
        assert_eq!(
            pairs,
            [
                ("api", "cache", "cache"),
                ("api", "ext:api.stripe.com", "http"),
                ("api", "postgres", "database"),
                ("api", "rabbitmq", "queue"),
                ("worker", "rabbitmq", "queue"),
            ]
        );
        let api_pg = edge(&d, "api", "postgres");
        assert!(has(api_pg, "compose", "declared") && has(api_pg, "compose", "inferred"), "{api_pg:#?}");
        assert_eq!(api_pg.evidence[0].detail, "docker-compose.yml:8  - postgres");
        let api_mq = edge(&d, "api", "rabbitmq");
        assert!(has(api_mq, "compose", "declared") && has(api_mq, "env", "inferred"), "{api_mq:#?}");
        assert!(has(edge(&d, "worker", "rabbitmq"), "compose", "declared"));
        assert!(has(edge(&d, "api", "ext:api.stripe.com"), "env", "inferred"));
        assert!(has(edge(&d, "api", "cache"), "k8s", "inferred"));
    }

    #[test]
    fn demo_stack_json_has_no_credentials() {
        let json = serde_json::to_string(&demo(true)).unwrap();
        assert!(!json.contains("devpass") && !json.contains("guest:guest"), "{json}");
        assert!(json.contains("postgres://••••@postgres:5432/app"), "{json}");
        // camelCase contract keys.
        for key in ["\"nodes\"", "\"edges\"", "\"endpoint\"", "\"tech\"", "\"confidence\"", "\"detail\"", "\"evidence\""] {
            assert!(json.contains(key), "{key}");
        }
    }

    #[test]
    fn redaction() {
        assert_eq!(redact("DATABASE_URL=postgres://app:devpass@db:5432/app"), "DATABASE_URL=postgres://••••@db:5432/app");
        assert_eq!(redact("- POSTGRES_PASSWORD=devpass"), "- POSTGRES_PASSWORD=••••••");
        assert_eq!(redact("POSTGRES_PASSWORD: devpass"), "POSTGRES_PASSWORD: ••••••");
        assert_eq!(redact("\"apiKey\": \"sk_live_1\","), "\"apiKey\": \"••••••\",");
        assert_eq!(redact("export GITHUB_TOKEN='a b'"), "export GITHUB_TOKEN='••••••'");
        assert_eq!(redact("x=https://h/cb?client_secret=abc&y=1"), "x=https://h/cb?client_secret=••••••&y=1");
        assert_eq!(redact("mongodb+srv://u:p@a@c.example.net,d:1/x"), "mongodb+srv://••••@c.example.net,d:1/x");
        assert_eq!(redact("private-key: k"), "private-key: ••••••");
        assert_eq!(redact("Authorization: Bearer eyJabc.def"), "Authorization: ••••••");
        assert_eq!(redact("DB_PASSWORD=two words\nNEXT=1"), "DB_PASSWORD=••••••\nNEXT=1");
        assert_eq!(redact("TOKEN=abc  "), "TOKEN=••••••  ");
        assert_eq!(redact("Authorization: Basic user:pass"), "Authorization: ••••••");
        // Untouched: no secret key, no userinfo; idempotent.
        assert_eq!(redact("API_URL=http://localhost:8000"), "API_URL=http://localhost:8000");
        assert_eq!(redact(&redact("PASSWORD=x url=redis://:p@h")), "PASSWORD=•••••• url=redis://••••@h");
    }

    /// What a model asks a tool for is often JSON in a text of other JSON: `{"input":"{\"password\":\"x\"}"}`.
    #[test]
    fn redacts_json_inside_a_json_text() {
        let args = |secret: &str| serde_json::json!({ "user": "ada", "password": secret, "api_key": secret, "note": "say \"hi\"" });
        for secret in ["hunter2", "hunter2\"hunter2", "hunter2\\", "\\\"hunter2\\\\\""] {
            let (mut sent, mut wanted) = (args(secret).to_string(), args(MASK).to_string());
            for depth in 0..4 {
                assert_eq!(redact(&sent), wanted, "{depth}");
                [sent, wanted] = [sent, wanted].map(|text| serde_json::json!([{ "tool": "login", "input": text }, "next"]).to_string());
            }
        }
        // Nothing to hide, and a text that was cut off.
        assert_eq!(redact(r#"{\"token\":\"\",\"n\":1}"#), r#"{\"token\":\"\",\"n\":1}"#);
        assert_eq!(redact(r#"{\"token\":\"hunt"#), format!(r#"{{\"token\":\"{MASK}"#));
    }

    /// JSON as .NET writes it by default: a quote in a text is `\u0022`, and `'` is `\u0027`.
    fn dotnet_json(value: &serde_json::Value) -> String {
        let text = value.to_string();
        let (mut out, mut chars) = (String::new(), text.chars());
        while let Some(c) = chars.next() {
            match (c, if c == '\\' { chars.next() } else { None }) {
                (_, Some('"')) => out.push_str(r"\u0022"),
                ('\'', _) => out.push_str(r"\u0027"),
                (_, escaped) => out.extend([c].into_iter().chain(escaped)),
            }
        }
        out
    }

    #[test]
    fn redacts_json_inside_a_json_text_from_dotnet() {
        let args = |secret: &str| serde_json::json!({ "user": "ada", "password": secret, "api_key": secret, "note": "it's \"hi\"" });
        for secret in ["hunter2", "hunter2\"hunter2", "it's hunter2", "hunter2\\", "\\\"hunter2\\\\\"", r"\u0022hunter2\u0022"] {
            // Each bit says who writes one of the texts, from the inside out: .NET, or something else that writes `\"`.
            for writers in 0..32 {
                let write = |value: &serde_json::Value, depth: i32| if writers >> depth & 1 == 1 { dotnet_json(value) } else { value.to_string() };
                let (mut sent, mut wanted) = (write(&args(secret), 0), write(&args(MASK), 0));
                for depth in 1..=5 {
                    assert_eq!(redact(&sent), wanted, "{writers:05b}");
                    [sent, wanted] = [sent, wanted].map(|text| write(&serde_json::json!([{ "tool": "login", "input": text }, "next"]), depth));
                }
            }
        }
        for (sent, wanted) in [
            // As Python prints a dict, also with a space before what comes next.
            (r"{\u0027token\u0027: \u0027hunter2\u0027, \u0027n\u0027: 1}", r"{\u0027token\u0027: \u0027••••••\u0027, \u0027n\u0027: 1}"),
            // Nothing to hide, a text that was cut off, and one that only looks like a quote.
            (r"{\u0022token\u0022:\u0022\u0022,\u0022n\u0022:1}", r"{\u0022token\u0022:\u0022\u0022,\u0022n\u0022:1}"),
            (r"{\u0022token\u0022:\u0022hunt", r"{\u0022token\u0022:\u0022••••••"),
            (r#"{"token":"u0022hunter2","n":1}"#, r#"{"token":"••••••","n":1}"#),
            // The address ends where its text does, so what comes after it isn't taken for a password.
            (
                r"{\u0022url\u0022:\u0022redis://:pw@h:1\u0022,\u0022to\u0022:\u0022a@b.c\u0022}",
                r"{\u0022url\u0022:\u0022redis://••••@h:1\u0022,\u0022to\u0022:\u0022a@b.c\u0022}",
            ),
        ] {
            assert_eq!(redact(sent), wanted);
        }
    }

    #[test]
    fn redacting_a_long_line_of_secrets_is_fast() {
        // A prompt, a page or a tool's answer can be one long line, with spaces or without any.
        let texts = [
            ("token: a ", "token: •••••• "),
            ("token=a&", "token=••••••&"),
            ("token=,", "token=,"),
            (r#"{\"token\":\"a\"},"#, r#"{\"token\":\"••••••\"},"#),
            (r"{\u0022token\u0022:\u0022a\u0022},", r"{\u0022token\u0022:\u0022••••••\u0022},"),
            (r"http://a\u0022", r"http://a\u0022"),
            (r"a\\\\\\\\", r"a\\\\\\\\"),
            (r#"{"prompt_tokens":12,"completion_tokens":34},"#, r#"{"prompt_tokens":••••••,"completion_tokens":••••••},"#),
        ];
        for (text, masked) in texts {
            let started = std::time::Instant::now();
            assert_eq!(redact(&text.repeat(20_000)), masked.repeat(20_000));
            assert!(started.elapsed() < std::time::Duration::from_secs(5), "{text}: {:?}", started.elapsed());
        }
    }

    #[test]
    fn code_scan_is_opt_in() {
        let dir = tempfile::tempdir().unwrap();
        let services = vec![svc(dir.path(), "web", None), svc(dir.path(), "pg", Some(5432))];
        write(dir.path(), "web/src/db.ts", "connect('postgres://localhost:5432/app');\n");
        assert!(discover(dir.path(), &services, false).edges.is_empty());
        let d = discover(dir.path(), &services, true);
        assert_eq!(d.edges.len(), 1);
        assert_eq!((d.edges[0].from.as_str(), d.edges[0].to.as_str()), ("web", "pg"));
        assert_eq!(d.edges[0].evidence[0].source, "code");
        assert_eq!(d.edges[0].evidence[0].detail, "web/src/db.ts:1  connect('postgres://localhost:5432/app');");
    }

    #[test]
    fn compose_name_maps_to_service_without_build() {
        let dir = tempfile::tempdir().unwrap();
        let services = vec![svc(dir.path(), "apps/web", Some(3000))];
        write(
            dir.path(),
            "compose.yaml",
            "services:\n  web:\n    image: node:20\n    ports: [\"3000:3000\"]\n    links: [\"db:database\"]\n  db:\n    image: mysql:8\n    ports:\n      - target: 3306\n        published: \"3307\"\n",
        );
        let d = discover(dir.path(), &services, false);
        assert_eq!(d.nodes.len(), 1, "{:#?}", d.nodes);
        assert_eq!((d.nodes[0].key.as_str(), d.nodes[0].kind.as_str(), d.nodes[0].endpoint.as_deref()), ("db", "database", Some("localhost:3307")));
        assert_eq!(d.edges.len(), 1);
        assert_eq!((d.edges[0].from.as_str(), d.edges[0].to.as_str(), d.edges[0].kind.as_str()), ("apps/web", "db", "database"));
        assert_eq!(d.edges[0].evidence[0].detail, "compose.yaml:5  links: [\"db:database\"]");
    }

    #[test]
    fn workspace_that_is_a_service_itself() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("Shop");
        write(&root, "compose.yaml", "services:\n  shop:\n    image: node:20\n    depends_on: [db]\n  db:\n    image: postgres:16\n");
        write(&root, ".env", "REDIS_URL=redis://localhost:6379\n");
        write(&root, "worker/.env", "SHOP_URL=http://shop:3000\n");
        let own = ServiceRef { key: ".".into(), path: root.to_string_lossy().into(), port: None };
        let d = discover(&root, &[own, svc(&root, "worker", None)], false);
        let nodes: Vec<&str> = d.nodes.iter().map(|n| n.key.as_str()).collect();
        assert_eq!(nodes, ["db", "redis@localhost:6379"]);
        assert_eq!(summary(&d).1, [".→db", ".→redis@localhost:6379", "worker→."]);
        assert_eq!(edge(&d, ".", "redis@localhost:6379").evidence[0].detail, ".env:1  REDIS_URL=redis://localhost:6379");
    }

    #[test]
    fn compose_ports_are_all_known() {
        let dir = tempfile::tempdir().unwrap();
        let services = vec![svc(dir.path(), "api", None)];
        write(
            dir.path(),
            "compose.yaml",
            "services:\n  rabbitmq:\n    image: rabbitmq:3-management\n    ports: [\"15672:15672\", \"5672:5672\"]\n  db:\n    image: postgres:16\n",
        );
        write(dir.path(), "api/.env", "AMQP_URL=amqp://localhost:5672\n");
        let d = discover(dir.path(), &services, false);
        let nodes: Vec<_> = d.nodes.iter().map(|n| (n.key.as_str(), n.endpoint.as_deref(), n.ports.as_slice())).collect();
        assert_eq!(nodes, [("db", None, &[][..]), ("rabbitmq", Some("localhost:15672"), &[15672, 5672][..])]);
        assert_eq!((d.edges[0].from.as_str(), d.edges[0].to.as_str()), ("api", "rabbitmq"));
        assert!(serde_json::to_string(&d).unwrap().contains("\"ports\":[15672,5672]"));
    }

    #[test]
    fn compose_container_names_are_known() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(
            root,
            "compose.yml",
            "services:\n  cache:\n    image: redis:7\n    container_name: My-Redis\n  sessions:\n    image: redis:7\n    container_name: db\n  db:\n    image: postgres:16\n",
        );
        write(root, "api/.env", "REDIS_URL=redis://my-redis:6379\nDATABASE_URL=postgres://db:5432/app\n");
        let d = discover(root, &[svc(root, "api", None)], false);
        let nodes: Vec<_> = d.nodes.iter().map(|n| (n.key.as_str(), n.container_name.as_deref())).collect();
        assert_eq!(nodes, [("cache", Some("my-redis")), ("db", None), ("sessions", Some("db"))]);
        assert!(has(edge(&d, "api", "cache"), "env", "inferred"));
        // A service's own name wins over another's container name.
        assert!(has(edge(&d, "api", "db"), "env", "inferred"));
        assert!(serde_json::to_string(&d).unwrap().contains("\"containerName\":\"my-redis\""));
    }

    /// Its nodes with their container names, and its links as "api→db".
    fn summary(d: &Discovery) -> (Vec<(&str, Option<&str>)>, Vec<String>) {
        let nodes = d.nodes.iter().map(|n| (n.key.as_str(), n.container_name.as_deref())).collect();
        (nodes, d.edges.iter().map(|e| format!("{}→{}", e.from, e.to)).collect())
    }

    #[test]
    fn container_names_of_two_folders_dont_merge_their_servers() {
        // Services with one name share the node `db`, but users-db and orders-db are two databases.
        let db = |name: &str| format!("services:\n  db:\n    image: postgres:16\n{name}");
        for (users, orders) in [
            ("    container_name: users-db\n", "    container_name: orders-db\n"),
            ("    container_name: users-db\n", ""),
            ("", "    container_name: orders-db\n"),
        ] {
            let dir = tempfile::tempdir().unwrap();
            let root = dir.path();
            write(root, "users/docker-compose.yml", &db(users));
            write(root, "orders/docker-compose.yml", &db(orders));
            write(root, "users/.env", "DATABASE_URL=postgres://users-db:5432/users\n");
            write(root, "orders/.env", "DATABASE_URL=postgres://orders-db:5432/orders\n");
            let d = discover(root, &[svc(root, "users", None), svc(root, "orders", None)], false);
            let (nodes, links) = summary(&d);
            assert_eq!(nodes, [("db", None), ("postgres@orders-db:5432", None), ("postgres@users-db:5432", None)]);
            assert_eq!(links, ["orders→postgres@orders-db:5432", "users→postgres@users-db:5432"]);
        }
    }

    #[test]
    fn container_name_holds_for_every_file_about_that_container() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let named = "services:\n  db:\n    image: postgres:16\n    container_name: app-db\n";
        write(root, "docker-compose.yml", named);
        // Compose adds an override to the file next to it.
        write(root, "docker-compose.override.yml", "services:\n  db:\n    ports: [\"5432:5432\"]\n");
        write(root, "api/docker-compose.yml", named);
        write(root, "api/.env", "DATABASE_URL=postgres://app-db:5432/app\n");
        let d = discover(root, &[svc(root, "api", None)], false);
        assert_eq!(summary(&d), (vec![("db", Some("app-db"))], vec!["api→db".to_string()]));
    }

    #[test]
    fn service_is_known_by_the_container_name_in_each_file() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "compose.yml", "services:\n  api:\n    build: ./api\n    container_name: shop-api\n");
        write(root, "api/compose.yml", "services:\n  app:\n    build: .\n    container_name: api-dev\n");
        write(root, "web/.env", "API_URL=http://shop-api:8000\n");
        write(root, "worker/.env", "API_URL=http://api-dev:8000\n");
        let d = discover(root, &[svc(root, "api", None), svc(root, "web", None), svc(root, "worker", None)], false);
        assert_eq!(summary(&d), (vec![], vec!["web→api".to_string(), "worker→api".to_string()]));
    }

    #[test]
    fn name_or_port_of_two_containers_is_neither() {
        // As in a compose file for tests. Traces don't choose one of them either.
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let db = |name: &str| format!("services:\n  {name}:\n    image: postgres:16\n    container_name: app-db\n    ports: [\"5432:5432\"]\n");
        write(root, "docker-compose.yml", &db("db"));
        write(root, "docker-compose.test.yml", &db("db-test"));
        write(root, "api/.env", "DATABASE_URL=postgres://localhost:5432/app\n");
        write(root, "worker/.env", "DATABASE_URL=postgres://app-db:5432/app\n");
        let d = discover(root, &[svc(root, "api", None), svc(root, "worker", None)], false);
        let (nodes, links) = summary(&d);
        assert_eq!(nodes, [("db", Some("app-db")), ("db-test", Some("app-db")), ("postgres@app-db:5432", None), ("postgres@localhost:5432", None)]);
        assert_eq!(links, ["api→postgres@localhost:5432", "worker→postgres@app-db:5432"]);
    }

    #[test]
    fn kubernetes_name_wins_over_a_container_name() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(
            root,
            "compose.yml",
            "services:\n  cache:\n    image: redis:7\n    container_name: redis-master\n  worker:\n    image: app\n    environment:\n      REDIS_URL: redis://redis-master:6379\n",
        );
        write(root, "k8s/redis.yml", "apiVersion: v1\nkind: Service\nmetadata:\n  name: redis-master\n");
        write(root, "api/.env", "REDIS_URL=redis://redis-master:6379\n");
        let d = discover(root, &[svc(root, "api", None)], false);
        // Containers of a compose file reach each other, not the cluster.
        assert_eq!(summary(&d).1, ["api→redis-master", "worker→cache"]);
    }

    #[test]
    fn every_name_of_this_machine_is_one_server() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "api/.env", "DATABASE_URL=postgres://127.0.0.1:5432/app\n");
        write(root, "api/.env.docker", "DATABASE_URL=postgres://host.docker.internal:5432/app\n");
        write(root, "worker/.env", "DATABASE_URL=postgres://localhost/app\nOTHER_URL=postgres://0.0.0.0:5433/app\n");
        let d = discover(root, &[svc(root, "api", None), svc(root, "worker", None)], false);
        let nodes: Vec<_> = d.nodes.iter().map(|n| (n.key.as_str(), n.endpoint.as_deref())).collect();
        assert_eq!(nodes, [("postgres@localhost:5432", Some("localhost:5432")), ("postgres@localhost:5433", Some("localhost:5433"))]);
        assert_eq!(summary(&d).1, ["api→postgres@localhost:5432", "worker→postgres@localhost:5432", "worker→postgres@localhost:5433"]);
        assert_eq!(edge(&d, "api", "postgres@localhost:5432").evidence.len(), 2);
        // What was removed while each name had its own node can still be told.
        let written = |from: &str, to: &str| edge(&d, from, to).written.iter().cloned().collect::<Vec<_>>();
        assert_eq!(written("api", "postgres@localhost:5432"), ["postgres@127.0.0.1:5432", "postgres@host.docker.internal:5432"]);
        assert_eq!(written("worker", "postgres@localhost:5432"), ["postgres@localhost:5432"]);
        assert_eq!(written("worker", "postgres@localhost:5433"), ["postgres@0.0.0.0:5433"]);
        assert!(serde_json::to_string(&d).unwrap().contains("\"written\":[\"postgres@0.0.0.0:5433\"]"));
    }

    #[test]
    fn only_a_server_on_this_machine_says_how_files_write_it() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "compose.yml", "services:\n  cache:\n    image: redis:7\n    ports: [\"6379:6379\"]\n");
        write(root, "api/.env", "REDIS_URL=redis://127.0.0.1:6379\nDATABASE_URL=postgres://10.0.0.5:5432/app\n");
        let d = discover(root, &[svc(root, "api", None)], false);
        assert_eq!(summary(&d).1, ["api→cache", "api→postgres@10.0.0.5:5432"]);
        assert!(!serde_json::to_string(&d).unwrap().contains("written"));
    }

    #[test]
    fn helm_templates_skipped() {
        let dir = tempfile::tempdir().unwrap();
        let manifest = |name: &str| format!("apiVersion: v1\nkind: Service\nmetadata:\n  name: {name}\n");
        write(dir.path(), "charts/app/templates/svc.yaml", &manifest("templated"));
        write(dir.path(), "deploy/helmish.yaml", &format!("{}  labels: {{{{ .Values.labels }}}}\n", manifest("braces")));
        write(dir.path(), "deploy/plain.yaml", &manifest("plain"));
        let d = discover(dir.path(), &[], false);
        let keys: Vec<&str> = d.nodes.iter().map(|n| n.key.as_str()).collect();
        assert_eq!(keys, ["plain"]);
    }

    #[test]
    fn env_infra_without_compose_and_self_edges_dropped() {
        let dir = tempfile::tempdir().unwrap();
        let services = vec![svc(dir.path(), "api", Some(8000))];
        write(
            dir.path(),
            "api/.env.local",
            "# REDIS_URL=redis://old:6379\nREDIS_URL=redis://localhost\nKAFKA_BROKERS=k1:9093,k2:9093\nSELF=http://localhost:8000\nLAN=http://10.0.0.5:80\n",
        );
        let d = discover(dir.path(), &services, false);
        let keys: Vec<&str> = d.nodes.iter().map(|n| n.key.as_str()).collect();
        assert_eq!(keys, ["kafka@k1:9093", "redis@localhost:6379"]);
        assert_eq!(d.nodes[1].endpoint.as_deref(), Some("localhost:6379"));
        let pairs: Vec<(&str, &str)> = d.edges.iter().map(|e| (e.from.as_str(), e.to.as_str())).collect();
        assert_eq!(pairs, [("api", "kafka@k1:9093"), ("api", "redis@localhost:6379")]);
        assert_eq!(d.edges[1].evidence[0].detail, "api/.env.local:2  REDIS_URL=redis://localhost");
    }

    /// Its nodes, and its links as "api→db  <evidence>", from these files in a service `api` (and in others, if named).
    fn from_files(files: &[(&str, &str)]) -> (Vec<String>, Vec<String>) {
        let dir = tempfile::tempdir().unwrap();
        for (path, text) in files {
            write(dir.path(), path, text);
        }
        let d = discover(dir.path(), &[svc(dir.path(), "api", None), svc(dir.path(), "orders", Some(4100))], false);
        let details = |e: &Edge| e.evidence.iter().map(|x| format!("{}→{}  [{}] {}", e.from, e.to, x.source, x.detail)).collect::<Vec<_>>();
        (d.nodes.iter().map(|n| n.key.clone()).collect(), d.edges.iter().flat_map(details).collect())
    }

    #[test]
    fn spring_config_puts_infrastructure_on_the_map() {
        let yml = r#"# The API of https://docs.spring.io and postgres://commented:5432/out
server:
  port: 8080
spring:
  application:
    name: api
  datasource:
    url: jdbc:postgresql://localhost:5432/orders?user=app&password=hunter2 # not redis://comment:6379
    username: app
  data:
    mongodb:
      uri: ${MONGO_URI:mongodb://app:hunter2@${MONGO_HOST:localhost}:27017/orders}
    redis:
      url: "redis://:hunter2@cache.internal:6379"
  kafka:
    bootstrap-servers:
      - k1:9092
      - k2:9092
    consumer:
      group-id: api
  rabbitmq:
    addresses: ${RABBIT_URL}
stripe:
  base-url: https://api.stripe.com/v1
  docs-url: https://docs.stripe.com/api
orders:
  url: http://localhost:4100
---
spring:
  config:
    activate:
      on-profile: prod
  datasource:
    url: jdbc:postgresql://prod-db:5432/orders
---
spring:
  config:
    activate:
      on-profile: "!prod | staging"
  flyway:
    url: jdbc:mysql://localhost/legacy
"#;
        let (nodes, links) = from_files(&[
            ("api/src/main/resources/application.yml", yml),
            ("api/src/main/resources/application-prod.yml", "spring.datasource.url: jdbc:postgresql://prod-db:5432/orders\n"),
            ("api/src/test/resources/application.yml", "spring.datasource.url: jdbc:postgresql://test-db:5432/orders\n"),
            ("api/target/classes/application.yml", "spring.datasource.url: jdbc:postgresql://built:5432/orders\n"),
        ]);
        assert_eq!(
            nodes,
            ["ext:api.stripe.com", "kafka@k1:9092", "mongodb@localhost:27017", "mysql@localhost:3306", "postgres@localhost:5432", "redis@cache.internal:6379"]
        );
        let at = |line: usize, text: &str| format!("  [config] api/src/main/resources/application.yml:{line}  {text}");
        assert_eq!(
            links,
            [
                "api→ext:api.stripe.com".to_string() + &at(24, "base-url: https://api.stripe.com/v1"),
                "api→kafka@k1:9092".to_string() + &at(17, "- k1:9092"),
                "api→mongodb@localhost:27017".to_string() + &at(12, "uri: ${MONGO_URI:mongodb://••••@${MONGO_HOST:localhost}:27017/orders}"),
                "api→mysql@localhost:3306".to_string() + &at(41, "url: jdbc:mysql://localhost/legacy"),
                "api→orders".to_string() + &at(27, "url: http://localhost:4100"),
                "api→postgres@localhost:5432".to_string() + &at(8, "url: jdbc:postgresql://localhost:5432/orders?user=app&password=••••••"),
                "api→redis@cache.internal:6379".to_string() + &at(14, "url: \"redis://••••@cache.internal:6379\""),
            ]
        );
    }

    #[test]
    fn properties_ini_and_toml_put_infrastructure_on_the_map() {
        let (nodes, links) = from_files(&[
            (
                "api/src/main/resources/application.properties",
                "#spring.datasource.url=jdbc:postgresql://old:5432/x\n! redis://old:6379\nspring.datasource.url = jdbc:mariadb://localhost:3307/shop\n\
                 spring.kafka.bootstrap-servers=localhost:9092,localhost:9093\n%prod.spring.redis.url=redis://prod:6379\nabout=see https://spring.io for more\n",
            ),
            ("api/alembic.ini", "[alembic]\n; sqlalchemy.url = postgresql://old/x\nsqlalchemy.url = postgresql://app:hunter2@localhost/app ; the local one\n"),
            (
                "api/config.toml",
                "# redis = \"redis://old:6379\"\n[queue]\nurl = \"amqp://localhost\" # local\n[kafka]\nbrokers = [\n  \"k1:9092\",\n]\n[cache]\nprimary = { url = 'redis://localhost:6380' }\n\
                 [test.cache]\nurl = \"redis://test:6379\"\n",
            ),
            ("api/Cargo.toml", "[package]\nhomepage = \"https://shop.io\"\nrepository = \"https://github.com/shop/api\"\n"),
        ]);
        assert_eq!(
            nodes,
            ["kafka@k1:9092", "kafka@localhost:9092", "mysql@localhost:3307", "postgres@localhost:5432", "rabbitmq@localhost:5672", "redis@localhost:6380"]
        );
        assert!(
            links.contains(&"api→postgres@localhost:5432  [config] api/alembic.ini:3  sqlalchemy.url = postgresql://••••@localhost/app ; the local one".into()),
            "{links:#?}"
        );
        assert!(links.contains(&"api→kafka@k1:9092  [config] api/config.toml:6  \"k1:9092\",".into()), "{links:#?}");
    }

    #[test]
    fn dotnet_config_puts_infrastructure_on_the_map() {
        let json = r#"{
  // Comments are allowed here: "amqp://commented:5672"
  "$schema": "https://json.schemastore.org/appsettings.json",
  "Logging": { "LogLevel": { "Default": "Information" } }, /* "redis://commented:6379" */
  "AllowedHosts": "*",
  "Cors": { "AllowedOrigins": ["https://app.shop.io"] },
  "Kestrel": { "Endpoints": { "Http": { "Url": "http://*:5000" } } },
  "RabbitMq": { "Uri": "amqp://guest:hunter2@localhost:5672/" },
  "Kafka": { "BootstrapServers": "localhost:9092", "ApiKey": "hunter2" },
  "Stripe": { "BaseUrl": "https://api.stripe.com", "Name": "Stripe", "LicenseUrl": "https://stripe.com/legal" },
  "Test": { "Redis": "redis://test-cache:6379" },
}"#;
        let (nodes, links) = from_files(&[
            ("api/appsettings.json", json),
            ("api/appsettings.Development.json", r#"{"Cache":{"Url":"redis://localhost:6379"}}"#),
            ("api/appsettings.Production.json", r#"{"Cache":{"Url":"redis://prod-cache:6379"}}"#),
            ("api/bin/Debug/net9.0/appsettings.json", r#"{"Cache":{"Url":"redis://built:6379"}}"#),
            ("api/Api.Tests/appsettings.json", r#"{"Cache":{"Url":"redis://test-cache:6379"}}"#),
        ]);
        assert_eq!(nodes, ["ext:api.stripe.com", "kafka@localhost:9092", "rabbitmq@localhost:5672", "redis@localhost:6379"]);
        assert!(
            links.contains(
                &r#"api→kafka@localhost:9092  [config] api/appsettings.json:9  "Kafka": { "BootstrapServers": "localhost:9092", "ApiKey": "••••••" },"#.into()
            ),
            "{links:#?}"
        );
        assert!(!links.join("").contains("hunter2"), "{links:#?}");
    }

    #[test]
    fn node_and_python_config_put_infrastructure_on_the_map() {
        let (nodes, links) = from_files(&[
            (
                "api/config/default.json",
                r#"{"db":{"url":"postgres://localhost:5432/app"},"kafka":{"brokers":["localhost:9092","localhost:9093"]},"payments":"https://api.stripe.com","orders":"http://orders:4100"}"#,
            ),
            ("api/config/production.json", r#"{"db":{"url":"postgres://prod:5432/app"}}"#),
            ("api/config/README.md", "Set `redis://readme:6379` or \"redis://readme:6379\".\n"),
            (
                "api/config/config.json",
                "{\n  \"development\": { \"url\": \"mysql://root:hunter2@127.0.0.1:3306/dev\" },\n  \"test\": { \"url\": \"mysql://ci-db:3306/test\" },\n  \"production\": { \"url\": \"mysql://prod-db:3306/shop\" }\n}\n",
            ),
            (
                "api/config/cache.js",
                "// e.g. 'redis://commented:6379'\n/**\n * 'redis://commented:6379'\n */\nmodule.exports = {\n  help: \"it's at 'redis://quoted:6379'\",\n  \
                 cache: process.env.REDIS_URL || 'redis://localhost:6379',\n  sessions: process.env.NODE_ENV === 'production' ? 'redis://prod:6379' : `redis://localhost:6380`,\n};\n",
            ),
            (
                "api/src/kafka.config.ts",
                "export default new Kafka({\n  brokers: [process.env.BROKER ?? 'k1:9092'],\n  docs: { href: 'https://kafka.js.org' },\n});\n",
            ),
            (
                "api/settings.py",
                "\"\"\"\nSee\nhttps://docs.djangoproject.com/en/5.1/topics/settings/\n\"\"\"\n# CELERY = 'amqp://commented:5672'\nCELERY_BROKER_URL = os.environ.get('BROKER', \"amqp://localhost:5672\")\n\
                 KAFKA = env(\"KAFKA_BOOTSTRAP_SERVERS\", 'k2:9092')\n",
            ),
            (
                "api/package.json",
                r#"{"homepage":"https://shop.io","repository":{"url":"https://github.com/shop/api"},"scripts":{"db":"psql postgres://script:5432/app"}}"#,
            ),
        ]);
        assert_eq!(
            nodes,
            [
                "ext:api.stripe.com",
                "kafka@k1:9092",
                "kafka@k2:9092",
                "kafka@localhost:9092",
                "mysql@localhost:3306",
                "postgres@localhost:5432",
                "rabbitmq@localhost:5672",
                "redis@localhost:6379",
                "redis@localhost:6380"
            ]
        );
        for link in [
            "api→mysql@localhost:3306  [config] api/config/config.json:2  \"development\": { \"url\": \"mysql://••••@127.0.0.1:3306/dev\" },",
            "api→redis@localhost:6379  [config] api/config/cache.js:7  cache: process.env.REDIS_URL || 'redis://localhost:6379',",
            "api→rabbitmq@localhost:5672  [config] api/settings.py:6  CELERY_BROKER_URL = os.environ.get('BROKER', \"amqp://localhost:5672\")",
        ] {
            assert!(links.contains(&link.to_string()), "{link}\n{links:#?}");
        }
        assert!(links.iter().any(|l| l.starts_with("api→orders  [config] api/config/default.json:1  ")), "{links:#?}");
    }

    #[test]
    fn other_files_with_addresses_add_no_nodes() {
        let (nodes, links) = from_files(&[
            // Outside APIs count only in files that are config by name.
            ("api/locales/en.json", r#"{"help":"https://help.shop.io"}"#),
            ("api/tsconfig.json", r#"{"$schema":"https://json.schemastore.org/tsconfig"}"#),
            ("api/config/site.json", r#"{"url":"https://shop.io","links":{"code":"https://github.com/shop"}}"#),
            ("api/openapi.yaml", "servers:\n  - url: https://api.shop.io\ncomponents:\n  x: postgres://docs:5432/x\n"),
            // Example domains, wherever they are.
            ("api/.env", "PAYMENTS=https://api.example.com\nDATABASE_URL=postgres://db.example.org:5432/x\nHOOK=https://shop.example\n"),
            ("api/config/default.yml", "payments: https://payments.example.net\n"),
            // What a cluster or a build runs with, not this machine.
            ("api/.github/workflows/ci.yml", "env:\n  DATABASE_URL: postgres://ci:5432/x\n"),
            ("api/helm/values.yaml", "redis: redis://redis-master:6379\n"),
            ("api/deploy/api.yaml", "apiVersion: v1\nkind: ConfigMap\ndata:\n  REDIS_URL: redis://cluster:6379\n"),
            // Not addresses, and files that can't be read.
            (
                "api/config/odd.yml",
                "a: 10:30\nb: jdbc:h2:mem:test\nc: jdbc:postgresql://${DB_HOST}:5432/x\nd: https://${REGION}.api.shop.io\ne: ${UNCLOSED\n1: x:1\n",
            ),
            ("api/config/broken.yml", "a: [redis://localhost:6379\n"),
            ("api/config/broken.json", "{\"a\": \"redis://localhost"),
            ("api/config/spring.xml", "<beans xmlns=\"http://www.springframework.org/schema/beans\">"),
        ]);
        assert_eq!((nodes, links), (vec![], vec![]));
    }

    #[test]
    fn spring_files_are_read_as_spring_does() {
        let (nodes, links) = from_files(&[
            // Maven replaces `@…@` when it builds. No YAML text can begin so.
            (
                "api/src/main/resources/application.yml",
                "info:\n  version: @project.version@\nspring:\n  profiles:\n    active:\n      - @profile@\n  datasource:\n    url: jdbc:postgresql://localhost:5432/orders\n",
            ),
            // One file can have a document for each profile.
            (
                "api/src/main/resources/application.properties",
                "a.url=redis://localhost:6379\n#---\nspring.config.activate.on-profile=prod\na.url=redis://prod:6379\n#---\n\
                 spring.config.activate.on-profile=dev\na.url=redis://dev:6379\n!---\na.url=redis://prod:6379\nspring.config.activate.on-profile=prod | staging\n",
            ),
        ]);
        assert_eq!(nodes, ["postgres@localhost:5432", "redis@dev:6379", "redis@localhost:6379"]);
        assert!(
            links.contains(
                &"api→postgres@localhost:5432  [config] api/src/main/resources/application.yml:8  url: jdbc:postgresql://localhost:5432/orders".into()
            ),
            "{links:#?}"
        );
    }

    #[test]
    fn addresses_that_nothing_calls_add_no_nodes() {
        let (nodes, _) = from_files(&[
            // Names of schemas and namespaces, whatever they stand under.
            ("api/config/Names.java", "String XSD = \"http://www.w3.org/2001/XMLSchema\"; String SOAP = \"http://schemas.xmlsoap.org/soap/envelope/\";"),
            ("api/config/rules.json", r#"{"draft":"https://json-schema.org/draft-07","lint":"https://json.schemastore.org/eslintrc"}"#),
            // Pages to be opened.
            ("api/config/OpenApiConfig.java", "new OpenAPI().info(new Info().contact(new Contact().name(\"Shop\").url(\"https://shop.io\")));"),
            ("api/next.config.js", "module.exports = { redirects: () => [{ source: '/x', destination: 'https://social.shop.io/x' }] };\n"),
            // Brokers of something else than Kafka.
            ("api/config/queues.yml", "mqtt:\n  brokers: [\"localhost:1883\"]\nrabbit:\n  brokers: [\"localhost:5672\"]\n"),
        ]);
        assert_eq!(nodes, [""; 0]);
    }

    #[test]
    fn a_container_can_be_called_example() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "compose.yml", "services:\n  example:\n    image: shop\n  invalid:\n    image: redis\n");
        write(root, "api/.env", "SHOP=http://example:3000\nCACHE=redis://invalid:6379\nHOOK=https://shop.invalid\n");
        assert_eq!(summary(&discover(root, &[svc(root, "api", None)], false)).1, ["api→example", "api→invalid"]);
    }

    #[test]
    fn config_files_lead_to_the_nodes_of_compose() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(
            root,
            "compose.yml",
            "services:\n  db:\n    image: postgres:16\n    ports: [\"5432:5432\"]\n  search:\n    image: elasticsearch:9\n  jobs:\n    image: jobs\n    \
             environment:\n      SPRING_DATASOURCE_URL: jdbc:postgresql://db:5432/jobs\n",
        );
        write(root, "api/application.yml", "spring.datasource.url: jdbc:postgresql://localhost:5432/orders\nsearch.url: http://search:9200\n");
        // Read as the compose file it is.
        write(root, "api/compose-dev.yml", "services:\n  tool:\n    image: tool\n    environment:\n      DATABASE_URL: postgres://elsewhere:5432/x\n");
        let d = discover(root, &[svc(root, "api", None)], false);
        assert_eq!(summary(&d).1, ["api→db", "api→search", "jobs→db"]);
        assert_eq!(edge(&d, "api", "db").evidence[0].detail, "api/application.yml:1  spring.datasource.url: jdbc:postgresql://localhost:5432/orders");
        assert_eq!(edge(&d, "api", "search").kind, "database");
    }

    #[test]
    fn env_files_know_jdbc_urls_and_every_name_for_a_broker_list() {
        for (line, node) in [
            ("SPRING_DATASOURCE_URL=jdbc:postgresql://localhost:5432/orders", "postgres@localhost:5432"),
            ("SPRING_R2DBC_URL=r2dbc:mysql://localhost/orders", "mysql@localhost:3306"),
            ("KAFKA_BROKERS=k1:9092,k2:9092", "kafka@k1:9092"),
            ("EVENT_BROKERS=k1:9092", "kafka@k1:9092"),
            ("KAFKA_BROKER_LIST=k1:9092", "kafka@k1:9092"),
            ("KAFKA_BOOTSTRAP_SERVERS=k1:9092", "kafka@k1:9092"),
            ("KAFKA_BOOTSTRAP_SERVER=k1:9092", "kafka@k1:9092"),
            ("SPRING_KAFKA_BOOTSTRAP_SERVERS=k1:9092", "kafka@k1:9092"),
            ("BOOTSTRAP_SERVERS=k1:9092", "kafka@k1:9092"),
            ("Kafka__BootstrapServers=k1:9092", "kafka@k1:9092"),
            ("kafka.bootstrap.servers=k1:9092", "kafka@k1:9092"),
        ] {
            assert_eq!(from_files(&[("api/.env", line)]).0, [node], "{line}");
        }
        assert_eq!(from_files(&[("api/.env", "BROKER_ADDRESS=mqtt:1883\nSERVERS=a:80\nDB=jdbc:h2:mem:test\n")]).0, [""; 0]);
    }

    #[test]
    fn quotes_in_a_text_dont_hide_what_comes_after_it() {
        let json = r#"{ "quote": "\"", "path": "C:\\", "latest": "redis://localhost:6379" }"#;
        assert_eq!(from_files(&[("api/config/latest.json", json)]).0, ["redis@localhost:6379"]);
        let python = "QUOTE = '\"'\nNOTE = '''it's\nhere'''\nCACHE = 'redis://localhost:6379'\n";
        assert_eq!(from_files(&[("api/settings.py", python)]).1, ["api→redis@localhost:6379  [config] api/settings.py:4  CACHE = 'redis://localhost:6379'"]);
    }

    #[test]
    fn a_large_config_file_is_read_fast() {
        let rows: Vec<String> =
            (0..4_000).map(|i| format!(r#"{{"id":{i},"password":"x","image":"https://cdn.shop.io/{i}.png","cache":"redis://h:{i}"}}"#)).collect();
        for separator in [",", ",\n"] {
            let started = std::time::Instant::now();
            assert_eq!(from_files(&[("api/config/rows.json", &format!("[{}]", rows.join(separator)))]).0.len(), 4_000);
            assert!(started.elapsed() < std::time::Duration::from_secs(5), "{:?}", started.elapsed());
        }
    }
}
