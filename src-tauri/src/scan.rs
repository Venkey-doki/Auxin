//! Service detection: walks a workspace folder and turns each child repo into a
//! `DetectedService` with suggested start commands.

use serde::Serialize;
use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandSuggestion {
    pub label: String,
    pub command: String,
    pub source: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedService {
    /// Absolute path; doubles as the stable id.
    pub id: String,
    pub name: String,
    pub path: String,
    pub kind: String,
    pub framework: Option<String>,
    pub suggestions: Vec<CommandSuggestion>,
    pub default_command: Option<String>,
    /// Absolute path of a virtualenv found inside the service folder.
    pub venv: Option<String>,
    pub port_hint: Option<u16>,
    /// Already depends on an OpenTelemetry SDK, so it can export spans to Auxin unchanged.
    pub otel: bool,
    /// Its own `.env` points the exporter somewhere (`OTEL_EXPORTER_OTLP_[TRACES_]ENDPOINT`):
    /// Auxin leaves that alone unless told otherwise.
    pub otel_endpoint: bool,
    /// `OTEL_BSP_SCHEDULE_DELAY` from its own `.env`: how long it holds finished spans, in ms.
    pub otel_schedule_delay: Option<String>,
    /// `OTEL_SERVICE_NAME` from its own `.env`; its spans carry this name.
    pub otel_service_name: Option<String>,
    /// Depends on the Langfuse SDK.
    pub langfuse: bool,
    /// That is the JavaScript SDK, which prefers other address variables than the Python one.
    pub langfuse_js: bool,
    /// It has a Langfuse key of its own, so Auxin leaves its Langfuse setup alone.
    /// Only whether one exists: the value never leaves this file.
    pub langfuse_keys: bool,
    /// The Langfuse addresses in its own settings, each with its variable: which one the SDK uses
    /// also depends on the variables set in Auxin.
    pub langfuse_urls: Vec<(String, String)>,
}

const LANGFUSE_KEYS: &[&str] = &["LANGFUSE_PUBLIC_KEY", "LANGFUSE_SECRET_KEY"];
const LANGFUSE_URLS: &[&str] = &["LANGFUSE_BASE_URL", "LANGFUSE_HOST", "LANGFUSE_BASEURL"];

const SKIP_DIRS: &[&str] =
    &["node_modules", "dist", "build", "target", "coverage", "__pycache__", "venv", ".venv", "env", "vendor", "out", "tmp", "logs", "results", "data"];

/// Containers that commonly hold several services in a monorepo.
const NESTED_PARENTS: &[&str] = &["apps", "services", "packages", "backend", "servers"];

/// The names under which Compose looks for its file.
const COMPOSE_FILES: &[&str] = &["compose.yaml", "compose.yml", "docker-compose.yaml", "docker-compose.yml"];

const JAVA_BUILDS: &[&str] = &["pom.xml", "build.gradle", "build.gradle.kts"];

/// The Makefile targets that make a folder a service, the likeliest first.
const RUN_TARGETS: &[&str] = &["dev", "run", "start", "serve", "up", "local"];

/// Folders of a repo that by their name only hold samples or tests.
const SAMPLE_DIRS: &[&str] = &["example", "examples", "sample", "samples", "fixtures", "test", "tests", "__tests__", "e2e", "docs"];

pub fn scan(root: &Path) -> Vec<DetectedService> {
    let mut found = Vec::new();
    if let Some(svc) = detect(root) {
        // Either a single repo, or a folder of repos with a compose file for the databases or a package.json for some
        // tools next to them.
        let is_python = has_python_manifest(root) || svc.suggestions.iter().any(|s| s.source.ends_with(".py"));
        let depth_left = u8::from(has_only_compose(&svc));
        push_with_nested(svc, root, &mut found);
        scan_inside(root, root, is_python, &mut found, depth_left);
    } else {
        scan_children(root, &mut found, 1);
    }
    found.sort_by_key(|a| a.name.to_lowercase());
    found.dedup_by(|a, b| a.id == b.id);
    found
}

fn scan_children(dir: &Path, found: &mut Vec<DetectedService>, depth_left: u8) {
    for d in folders_in(dir) {
        if let Some(svc) = detect(&d) {
            let goes_on = depth_left > 0 && has_only_compose(&svc);
            push_with_nested(svc, &d, found);
            if goes_on {
                scan_inside(&d, &d, false, found, depth_left - 1);
            }
        } else if depth_left > 0 {
            scan_children(&d, found, depth_left - 1);
        }
    }
}

/// Finds the services in `dir`, which is a service too, except those in the folders of `NESTED_PARENTS`.
fn scan_inside(dir: &Path, root: &Path, is_python: bool, found: &mut Vec<DetectedService>, depth_left: u8) {
    for d in folders_in(dir) {
        let name = file_name(&d);
        // A link to another folder of the workspace is no service of its own.
        let is_link = d.is_symlink() && fs::canonicalize(&d).ok().zip(fs::canonicalize(root).ok()).is_some_and(|(to, root)| to.starts_with(root));
        if is_link || SAMPLE_DIRS.contains(&name.to_lowercase().as_str()) {
            continue;
        }
        let svc = detect(&d);
        let goes_on = depth_left > 0 && svc.as_ref().is_none_or(has_only_compose) && !NESTED_PARENTS.contains(&name.as_str());
        if let Some(svc) = svc.filter(|s| stands_alone(&d, root, s, is_python)) {
            push_with_nested(svc, &d, found);
        }
        if goes_on {
            scan_inside(&d, root, is_python, found, depth_left - 1);
        }
    }
}

/// Whether nothing but a compose file makes it a service. That says little about the folders next to the file, so the search
/// goes as deep as without it.
fn has_only_compose(svc: &DetectedService) -> bool {
    svc.kind == "docker"
}

fn push_with_nested(svc: DetectedService, dir: &Path, found: &mut Vec<DetectedService>) {
    found.push(svc);
    for parent in NESTED_PARENTS {
        scan_children(&dir.join(parent), found, 0);
    }
}

/// Whether `svc`, in the folder `dir` of a workspace `root` that is a service too, is one of its own: it can be started, and
/// is no part of the workspace's own code.
fn stands_alone(dir: &Path, root: &Path, svc: &DetectedService, is_python: bool) -> bool {
    let Some(command) = &svc.default_command else { return false };
    let is_library = match command.as_str() {
        "cargo run" => {
            dir.join("src/lib.rs").is_file()
                && !dir.join("src/main.rs").is_file()
                && !dir.join("src/bin").is_dir()
                && !read(&dir.join("Cargo.toml")).is_some_and(|t| t.contains("[[bin]]"))
        }
        // Only a module of the workspace's own build: a repo of its own may start in a way that isn't known here.
        "go run ." => root.join("go.mod").is_file() && !dir.join("cmd").is_dir() && !has_code(dir, false, &["go"], &["package main"]),
        c if c.ends_with("spring-boot:run") || c.ends_with("bootRun") => {
            JAVA_BUILDS.iter().any(|f| root.join(f).is_file()) && !has_code(&dir.join("src/main"), true, &["java", "kt"], &["void main(", "fun main("])
        }
        _ => false,
    };
    // A main.py without a manifest can also be a module of the workspace, or a script.
    let only_code = svc.suggestions.iter().all(|s| s.source.ends_with(".py")) && !has_python_manifest(dir);
    !is_library && !(only_code && (is_python || ["src", "scripts", "tools"].contains(&file_name(dir).as_str())))
}

/// Whether a file in `dir` with one of these extensions has one of these texts.
fn has_code(dir: &Path, deep: bool, exts: &[&str], texts: &[&str]) -> bool {
    fs::read_dir(dir).into_iter().flatten().flatten().any(|e| {
        let path = e.path();
        if e.file_type().is_ok_and(|t| t.is_dir()) {
            return deep && has_code(&path, deep, exts, texts);
        }
        path.extension().is_some_and(|x| exts.iter().any(|e| x == *e)) && read(&path).is_some_and(|code| texts.iter().any(|t| code.contains(t)))
    })
}

/// The folders in `dir` that can be services, by name.
fn folders_in(dir: &Path) -> Vec<PathBuf> {
    let entries = fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path());
    let mut dirs: Vec<PathBuf> = entries.filter(|p| p.is_dir() && !is_skipped(p) && !is_venv(p)).collect();
    dirs.sort();
    dirs
}

fn has_python_manifest(dir: &Path) -> bool {
    ["requirements.txt", "pyproject.toml", "setup.py", "Pipfile", "manage.py"].iter().any(|m| dir.join(m).is_file())
}

fn is_skipped(p: &Path) -> bool {
    let name = file_name(p);
    name.starts_with('.') || SKIP_DIRS.contains(&name.as_str())
}

fn is_venv(p: &Path) -> bool {
    p.join("pyvenv.cfg").is_file()
}

fn file_name(p: &Path) -> String {
    p.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default()
}

/// Regular files only: a named pipe, as tools that keep secrets off the disk provide for `.env`, waits for a writer.
fn read(p: &Path) -> Option<String> {
    p.is_file().then(|| fs::read_to_string(p).ok())?
}

struct Builder {
    kind: Option<&'static str>,
    framework: Option<String>,
    suggestions: Vec<CommandSuggestion>,
    seen: BTreeSet<String>,
}

impl Builder {
    fn push(&mut self, label: impl Into<String>, command: impl Into<String>, source: &str) {
        let command = command.into();
        if self.seen.insert(command.clone()) {
            self.suggestions.push(CommandSuggestion { label: label.into(), command, source: source.into() });
        }
    }
    fn push_make(&mut self, targets: &[&String]) {
        for t in targets {
            self.push(format!("make {t}"), format!("make {t}"), "Makefile");
        }
    }
    fn kind(&mut self, k: &'static str) {
        if self.kind.is_none() {
            self.kind = Some(k);
        }
    }
}

fn detect(dir: &Path) -> Option<DetectedService> {
    let mut b = Builder { kind: None, framework: None, suggestions: Vec::new(), seen: BTreeSet::new() };
    let venv = find_venv(dir);

    // Order matters: the first suggestion becomes the default command, and an
    // explicit Procfile / package script / Makefile target beats a guess.
    detect_procfile(dir, &mut b);
    detect_node(dir, &mut b);
    let make = make_targets(dir);
    let runs: Vec<&String> = RUN_TARGETS.iter().filter_map(|t| make.iter().find(|m| m == t)).collect();
    b.push_make(&runs);
    let python_port = detect_python(dir, &mut b);
    detect_simple(dir, &mut b);
    if COMPOSE_FILES.iter().any(|f| dir.join(f).is_file()) {
        b.kind("docker");
        b.push("docker compose up", "docker compose up", "docker-compose");
    }
    if !runs.is_empty() {
        b.kind("make");
    }

    let kind = b.kind?;
    let default_command = b.suggestions.first().map(|s| s.command.clone());
    // Only offered: `make worker` can run for long, but doesn't tell that the folder is a service.
    b.push_make(&make.iter().filter(|t| may_run_on(t)).collect::<Vec<_>>());
    let langfuse_js = has_node_dep(dir, |n| n == "langfuse" || n.starts_with("@langfuse/"));
    let path = dir.to_string_lossy().into_owned();
    Some(DetectedService {
        id: path.clone(),
        name: file_name(dir),
        path,
        kind: kind.into(),
        framework: b.framework,
        suggestions: b.suggestions,
        default_command,
        venv: venv.map(|v| v.to_string_lossy().into_owned()),
        port_hint: port_from_env_file(dir).or(python_port),
        otel: uses_otel(dir),
        otel_endpoint: ["OTEL_EXPORTER_OTLP_ENDPOINT", "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT"].iter().any(|k| env_var(dir, k).is_some()),
        otel_schedule_delay: env_var(dir, "OTEL_BSP_SCHEDULE_DELAY"),
        otel_service_name: env_var(dir, "OTEL_SERVICE_NAME"),
        langfuse: langfuse_js || manifest_mentions(dir, |name| is_python_manifest(name).then_some("langfuse")),
        langfuse_js,
        langfuse_keys: LANGFUSE_KEYS.iter().any(|k| langfuse_var(dir, k, langfuse_js).is_some()),
        langfuse_urls: langfuse_urls(|k| langfuse_var(dir, k, langfuse_js)),
    })
}

/// Adds the Langfuse settings a service inherits from the login shell. `shell` is asked only
/// when a service uses the SDK, because reading the shell's variables can take seconds.
pub fn add_shell_langfuse<'a>(found: &mut [DetectedService], shell: impl Fn() -> &'a [(String, String)]) {
    for s in found.iter_mut().filter(|s| s.langfuse) {
        let var = |key: &str| shell().iter().find(|(k, v)| k == key && !v.is_empty()).map(|(_, v)| v.clone());
        s.langfuse_keys |= LANGFUSE_KEYS.iter().any(|k| var(k).is_some());
        // Traces are passed on to one of these, so they have to be what the SDK would see itself:
        // .env loaders leave a variable that the shell has already set alone.
        s.langfuse_urls = langfuse_urls(|k| var(k).or_else(|| langfuse_var(Path::new(&s.path), k, s.langfuse_js)));
    }
}

/// A Langfuse setting from the `.env` files the service loads. Unlike JavaScript's loaders, Python's
/// `load_dotenv()` goes up from the service's folder to the nearest `.env`, often a monorepo's root.
fn langfuse_var(dir: &Path, key: &str, js: bool) -> Option<String> {
    let own = env_var(dir, key);
    if js || own.is_some() {
        return own;
    }
    let nearest = dir.ancestors().map(|d| d.join(".env")).find(|f| f.is_file())?;
    file_var(&nearest, key)
}

fn langfuse_urls(var: impl Fn(&str) -> Option<String>) -> Vec<(String, String)> {
    LANGFUSE_URLS.iter().filter_map(|k| Some((k.to_string(), var(k)?))).collect()
}

/// Looks for an OpenTelemetry dependency in the folder's own manifests (not subfolders).
fn uses_otel(dir: &Path) -> bool {
    has_node_dep(dir, |n| n.starts_with("@opentelemetry/"))
        || manifest_mentions(dir, |name| match name {
            n if is_python_manifest(n) => Some("opentelemetry"),
            "go.mod" => Some("go.opentelemetry.io"),
            "pom.xml" | "build.gradle" | "build.gradle.kts" => Some("io.opentelemetry"),
            n if n.ends_with(".csproj") => Some("opentelemetry"),
            _ => None,
        })
}

fn has_node_dep(dir: &Path, wanted: impl Fn(&str) -> bool) -> bool {
    read(&dir.join("package.json"))
        .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
        .is_some_and(|pkg| ["dependencies", "devDependencies"].iter().filter_map(|k| pkg.get(k)?.as_object()).any(|d| d.keys().any(|n| wanted(n))))
}

fn is_python_manifest(name: &str) -> bool {
    matches!(name, "pyproject.toml" | "Pipfile" | "setup.py") || (name.starts_with("requirements") && name.ends_with(".txt"))
}

/// Whether a file directly in `dir` contains the lowercase text `needle` gives for its name.
fn manifest_mentions(dir: &Path, needle: impl Fn(&str) -> Option<&'static str>) -> bool {
    fs::read_dir(dir).into_iter().flatten().flatten().any(|e| {
        let Some(text) = needle(&e.file_name().to_string_lossy()) else { return false };
        read(&e.path()).is_some_and(|t| t.to_lowercase().contains(text))
    })
}

fn detect_procfile(dir: &Path, b: &mut Builder) {
    let Some(text) = read(&dir.join("Procfile")) else { return };
    for line in text.lines() {
        if let Some((name, cmd)) = line.split_once(':') {
            let (name, cmd) = (name.trim(), cmd.trim());
            if !name.is_empty() && !cmd.is_empty() && !name.starts_with('#') {
                b.kind("procfile");
                b.push(format!("Procfile: {name}"), cmd, "Procfile");
            }
        }
    }
}

fn detect_node(dir: &Path, b: &mut Builder) {
    let Some(text) = read(&dir.join("package.json")) else { return };
    let Ok(pkg) = serde_json::from_str::<serde_json::Value>(&text) else { return };
    b.kind("node");

    let pm = if dir.join("pnpm-lock.yaml").is_file() {
        "pnpm"
    } else if dir.join("yarn.lock").is_file() {
        "yarn"
    } else if dir.join("bun.lockb").is_file() || dir.join("bun.lock").is_file() {
        "bun"
    } else {
        "npm"
    };
    let run = |script: &str| match pm {
        "npm" if script == "start" => "npm start".to_string(),
        "npm" => format!("npm run {script}"),
        other => format!("{other} {script}"),
    };

    let deps = |key: &str| pkg.get(key).and_then(|d| d.as_object()).cloned().unwrap_or_default();
    let all: Vec<String> = deps("dependencies").keys().chain(deps("devDependencies").keys()).cloned().collect();
    let has = |n: &str| all.iter().any(|d| d == n);
    b.framework = [
        ("next", "Next.js"),
        ("@nestjs/core", "NestJS"),
        ("nuxt", "Nuxt"),
        ("@remix-run/node", "Remix"),
        ("@sveltejs/kit", "SvelteKit"),
        ("astro", "Astro"),
        ("vite", "Vite"),
        ("fastify", "Fastify"),
        ("express", "Express"),
        ("koa", "Koa"),
        ("hono", "Hono"),
        ("@angular/core", "Angular"),
    ]
    .iter()
    .find(|(dep, _)| has(dep))
    .map(|(_, label)| label.to_string());

    let Some(scripts) = pkg.get("scripts").and_then(|s| s.as_object()) else { return };
    // Long-running scripts first, in the order a developer usually wants them.
    const PREFERRED: &[&str] = &["dev", "start:dev", "develop", "serve", "start:local", "local", "start", "watch"];
    for name in PREFERRED {
        if scripts.contains_key(*name) {
            b.push(format!("{name} script"), run(name), "package.json");
        }
    }
    const NOT_SERVERS: &[&str] = &["build", "clean", "test", "lint", "format", "prepare", "postinstall", "preinstall", "typecheck"];
    for name in scripts.keys() {
        let base = name.split(':').next().unwrap_or(name);
        if !NOT_SERVERS.contains(&base) && !name.starts_with("pre") && !name.starts_with("post") {
            b.push(format!("{name} script"), run(name), "package.json");
        }
    }
}

/// Returns a port found in a self-launching entry point (`uvicorn.run(..., port=8000)`).
fn detect_python(dir: &Path, b: &mut Builder) -> Option<u16> {
    let entries = ["main_local.py", "app.py", "main.py", "server.py", "run.py", "wsgi.py", "serve.py"];
    let has_entry = entries.iter().any(|e| dir.join(e).is_file());
    if !has_python_manifest(dir) && !has_entry {
        return None;
    }
    b.kind("python");

    let reqs = read(&dir.join("requirements.txt")).unwrap_or_default().to_lowercase() + &read(&dir.join("pyproject.toml")).unwrap_or_default().to_lowercase();
    let framework = ["django", "fastapi", "flask", "streamlit"].into_iter().find(|f| reqs.contains(f));
    b.framework = framework.map(|f| match f {
        "django" => "Django".to_string(),
        "fastapi" => "FastAPI".to_string(),
        "flask" => "Flask".to_string(),
        _ => "Streamlit".to_string(),
    });

    if dir.join("manage.py").is_file() {
        b.push("Django dev server", "python manage.py runserver", "manage.py");
    }
    // Entry points that start their own server (`if __name__ == "__main__": uvicorn.run(...)`)
    // encode the developer's chosen host/port, so they win over a generic uvicorn call.
    let mut port = None;
    let mut plain_entries = Vec::new();
    for entry in entries {
        let Some(src) = read(&dir.join(entry)) else { continue };
        let main_block = src.rfind("if __name__").map(|i| &src[i..]).unwrap_or("");
        if !main_block.is_empty() && [".run(", "serve(", "serve_forever"].iter().any(|c| main_block.contains(c)) {
            b.push(entry.to_string(), format!("python {entry}"), entry);
            port = port.or_else(|| find_port_kwarg(main_block));
        } else {
            plain_entries.push(entry);
        }
    }
    // ASGI apps: look for `app = FastAPI(` in the usual module locations.
    for module in ["main.py", "app.py", "app/main.py", "src/main.py", "api/main.py"] {
        if let Some(src) = read(&dir.join(module)) {
            if src.contains("FastAPI(") {
                let dotted = module.trim_end_matches(".py").replace('/', ".");
                b.push(format!("uvicorn {dotted}"), format!("uvicorn {dotted}:app --reload"), module);
            }
            if module == "app.py" && src.contains("streamlit") {
                b.push("streamlit app", "streamlit run app.py", module);
            }
        }
    }
    for entry in plain_entries {
        b.push(entry.to_string(), format!("python {entry}"), entry);
    }
    if dir.join("app/__main__.py").is_file() {
        b.push("python -m app", "python -m app", "app/__main__.py");
    }
    port
}

fn find_port_kwarg(src: &str) -> Option<u16> {
    let i = src.find("port=")?;
    let digits: String = src[i + 5..].trim_start().chars().take_while(|c| c.is_ascii_digit()).collect();
    digits.parse().ok()
}

fn detect_simple(dir: &Path, b: &mut Builder) {
    // cmd takes what follows a / for options, and runs mvnw.cmd and gradlew.bat for these two.
    let here = if cfg!(windows) { r".\" } else { "./" };
    if dir.join("go.mod").is_file() {
        b.kind("go");
        b.push("go run", "go run .", "go.mod");
    }
    if dir.join("Cargo.toml").is_file() {
        b.kind("rust");
        b.push("cargo run", "cargo run", "Cargo.toml");
    }
    if dir.join("pom.xml").is_file() {
        b.kind("java");
        let mvn = if dir.join("mvnw").is_file() { format!("{here}mvnw") } else { "mvn".into() };
        b.push("Spring Boot (Maven)", format!("{mvn} spring-boot:run"), "pom.xml");
    }
    if dir.join("build.gradle").is_file() || dir.join("build.gradle.kts").is_file() {
        b.kind("java");
        let gradle = if dir.join("gradlew").is_file() { format!("{here}gradlew") } else { "gradle".into() };
        b.push("Gradle bootRun", format!("{gradle} bootRun"), "build.gradle");
    }
    if dir.join("Gemfile").is_file() && dir.join("config.ru").is_file() {
        b.kind("ruby");
        // A Ruby script, which Windows doesn't run by itself.
        b.push("rails server", if cfg!(windows) { "ruby bin/rails server" } else { "bin/rails server" }, "Gemfile");
    }
}

fn make_targets(dir: &Path) -> Vec<String> {
    let text = read(&dir.join("Makefile")).unwrap_or_default();
    text.lines()
        .filter(|l| !l.starts_with('\t') && !l.starts_with('.') && !l.starts_with('#'))
        .filter_map(|l| l.split_once(':').map(|(t, rest)| (t.trim(), rest)))
        .filter(|(t, rest)| !rest.starts_with('=') && !t.is_empty() && t.chars().all(|c| c.is_alphanumeric() || c == '-' || c == '_'))
        .map(|(t, _)| t.to_string())
        .collect()
}

/// Whether a make target sounds like something that keeps running, such as `worker` or `migrate-watch`.
fn may_run_on(target: &str) -> bool {
    const OTHERS: &[&str] = &["build", "check", "clean", "down", "format", "fmt", "install", "lint", "logs", "stop", "test", "tests"];
    let is = |words: &[&str]| target.split(['-', '_']).any(|w| words.contains(&w));
    (is(RUN_TARGETS) || is(&["server", "watch", "worker"])) && !is(OTHERS)
}

fn find_venv(dir: &Path) -> Option<PathBuf> {
    for name in [".venv", "venv", "env", ".env"] {
        let p = dir.join(name);
        if is_venv(&p) {
            return Some(p);
        }
    }
    // Custom-named virtualenvs (e.g. `py-env`) are recognised by pyvenv.cfg.
    fs::read_dir(dir).ok()?.flatten().map(|e| e.path()).find(|p| p.is_dir() && is_venv(p))
}

/// The service's own env files, most specific first.
const ENV_FILES: [&str; 3] = [".env.local", ".env.development", ".env"];

/// A non-empty `KEY=value` from the service's own env files, most specific file first.
fn env_var(dir: &Path, key: &str) -> Option<String> {
    ENV_FILES.iter().find_map(|f| file_var(&dir.join(f), key))
}

/// The env file that may set `key` for a service started with `command` in `dir`: one that the command or a script it
/// runs names, one of its own, or the nearest `.env` above it. A name counts when it's given with `--env-file`, or when
/// it or its folder has "env" in it, but a script in such a folder isn't one.
pub fn env_file_with(dir: &Path, command: &str, key: &str) -> Option<PathBuf> {
    let text = with_scripts(dir, command);
    let before = std::iter::once("").chain(words(&text));
    let is_script = |word: &str| word.ends_with(".sh") || read(&dir.join(word)).is_some_and(|text| text.starts_with("#!"));
    let says_env = |word: &str| {
        let mut parts = word.rsplit(['/', '\\']).map(|part| part.contains("env"));
        parts.next() == Some(true) || (parts.next() == Some(true) && !is_script(word))
    };
    let named = before.zip(words(&text)).filter(|(before, word)| before.starts_with("--env-file") || says_env(word)).map(|(_, word)| dir.join(word));
    let above = dir.ancestors().skip(1).map(|d| d.join(".env")).find(|f| f.is_file());
    named.chain(ENV_FILES.map(|f| dir.join(f))).chain(above).find(|f| file_var(f, key).is_some())
}

/// `command` and the text of the scripts it runs: shell scripts, the Makefile and those in `package.json`. The last two
/// count whole, whichever part of them runs, because their parts run each other and share variables.
fn with_scripts(dir: &Path, command: &str) -> String {
    let mut texts = vec![with_defaults(command)];
    let mut seen = BTreeSet::new();
    let mut next = 0;
    while next < texts.len() {
        let file = |word: &str| match word {
            "npm" | "pnpm" | "yarn" | "bun" | "--run" => Some("package.json".to_string()),
            "make" => Some("Makefile".to_string()),
            _ => word.ends_with(".sh").then(|| word.to_string()),
        };
        let files: Vec<String> = words(&texts[next]).filter_map(file).filter(|f| seen.insert(f.clone())).collect();
        let scripts = files.iter().filter_map(|f| if f == "package.json" { node_scripts(dir) } else { read(&dir.join(f)) });
        texts.extend(scripts.map(|text| with_defaults(&text)));
        next += 1;
    }
    texts.join("\n")
}

fn node_scripts(dir: &Path) -> Option<String> {
    let pkg: serde_json::Value = serde_json::from_str(&read(&dir.join("package.json"))?).ok()?;
    let scripts = pkg.get("scripts")?.as_object()?.values().filter_map(|s| s.as_str());
    Some(scripts.collect::<Vec<_>>().join("\n"))
}

/// `text` with the defaults of a shell's variables in their place: `config/local` for `${FILE:-config/local}`.
fn with_defaults(text: &str) -> String {
    let mut parts = text.split("${");
    let mut out = parts.next().unwrap_or_default().to_string();
    for part in parts {
        let after_name = part.trim_start_matches(|c: char| c.is_alphanumeric() || c == '_');
        match [":-", ":=", "-", "="].iter().find_map(|sign| after_name.strip_prefix(sign)) {
            Some(default) => {
                // A Makefile writes `$${FILE:-…}`.
                out.truncate(out.trim_end_matches('$').len());
                out += &default.replacen('}', "", 1);
            }
            None => out.extend(["${", part]),
        }
    }
    out
}

/// The words of a command or a script. A Makefile's `@` before a command isn't part of it.
fn words(text: &str) -> impl Iterator<Item = &str> {
    let parts = text.split(|c: char| c.is_whitespace() || "=\"'`;&|(){}".contains(c));
    parts.map(|word| word.trim_start_matches('@')).filter(|word| !word.is_empty())
}

/// The non-empty value that this env file sets `key` to.
pub fn file_var(file: &Path, key: &str) -> Option<String> {
    let text = read(file)?;
    // Loaders keep the last of two.
    let value = text.lines().rev().find_map(|l| env_value(l, key))?;
    (!value.is_empty()).then(|| value.to_string())
}

/// The value if `line` sets `key`, read as `.env` loaders do: there may be spaces around the `=`,
/// quotes around the value and a comment after it.
fn env_value<'a>(line: &'a str, key: &str) -> Option<&'a str> {
    let line = line.trim().trim_start_matches("export ").trim_start();
    let value = line.strip_prefix(key)?.trim_start().strip_prefix('=')?.trim_start();
    if let Some(quote) = value.chars().next().filter(|c| matches!(c, '"' | '\''))
        && let Some((quoted, _)) = value[1..].split_once(quote)
    {
        return Some(quoted);
    }
    let mut before_hash = value.match_indices('#').map(|(i, _)| &value[..i]);
    let end = before_hash.find(|v| v.is_empty() || v.ends_with(char::is_whitespace)).unwrap_or(value);
    // A quote that never closes is dropped.
    Some(end.trim_end().trim_start_matches(['"', '\'']))
}

fn port_from_env_file(dir: &Path) -> Option<u16> {
    ENV_FILES.iter().find_map(|f| read(&dir.join(f))?.lines().rev().find_map(|l| env_value(l, "PORT")?.parse().ok()))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `AUXIN_SCAN_ROOT=~/code cargo test scan_prints -- --nocapture --ignored`
    #[test]
    #[ignore]
    fn scan_prints() {
        let root = std::env::var("AUXIN_SCAN_ROOT").expect("set AUXIN_SCAN_ROOT");
        for s in scan(Path::new(&root)) {
            println!(
                "{:<55} {:<8} {:<10} {:?} venv={:?}",
                s.name,
                s.kind,
                s.framework.unwrap_or_default(),
                s.default_command,
                s.venv.map(|v| file_name(Path::new(&v)))
            );
        }
    }

    #[test]
    fn reads_the_services_own_otel_settings() {
        let dir = tempfile::tempdir().unwrap();
        for (path, text) in [
            ("api/package.json", r#"{"scripts":{"dev":"node ."},"dependencies":{"@opentelemetry/sdk-node":"1"}}"#),
            (
                "api/.env",
                "PORT=4000\nexport OTEL_SERVICE_NAME=\"orders-api\"\nOTEL_EXPORTER_OTLP_ENDPOINT=http://collector:4318\nOTEL_BSP_SCHEDULE_DELAY=1000\n",
            ),
            ("web/package.json", r#"{"scripts":{"dev":"node ."}}"#),
            ("web/.env", "OTEL_SERVICE_NAME=\nOTEL_EXPORTER_OTLP_TRACES_ENDPOINT_X=1\n"),
        ] {
            std::fs::create_dir_all(dir.path().join(path).parent().unwrap()).unwrap();
            std::fs::write(dir.path().join(path), text).unwrap();
        }
        let found: Vec<(String, bool, Option<String>, Option<String>)> =
            scan(dir.path()).into_iter().map(|s| (s.name, s.otel_endpoint, s.otel_schedule_delay, s.otel_service_name)).collect();
        assert!(found.contains(&("api".into(), true, Some("1000".into()), Some("orders-api".into()))), "{found:?}");
        // Empty values and keys that only start with the name don't count.
        assert!(found.contains(&("web".into(), false, None, None)), "{found:?}");
    }

    #[test]
    fn env_values_come_without_quotes_or_comments() {
        let dir = tempfile::tempdir().unwrap();
        for (line, value) in [
            ("K=1000", Some("1000")),
            ("K=1000 # ms", Some("1000")),
            ("K=1000\t# ms", Some("1000")),
            ("K=\"1000\" # ms", Some("1000")),
            ("export K='orders #1' # the api", Some("orders #1")),
            // Only a # after a space starts a comment.
            ("K=orders#1", Some("orders#1")),
            ("K=\"unclosed # here", Some("unclosed")),
            ("K= # not set", None),
            ("K=# not set", None),
            ("K=\"\"", None),
        ] {
            fs::write(dir.path().join(".env"), line).unwrap();
            assert_eq!(env_var(dir.path(), "K").as_deref(), value, "{line}");
        }
    }

    #[test]
    fn detects_opentelemetry() {
        let dir = tempfile::tempdir().unwrap();
        let files = [
            ("web/package.json", r#"{"scripts":{"dev":"node ."},"dependencies":{"@opentelemetry/sdk-node":"^0.57.0"}}"#),
            ("plain/package.json", r#"{"scripts":{"dev":"node ."},"dependencies":{"express":"^4"},"description":"no @opentelemetry/ here"}"#),
            ("api/requirements-dev.txt", "OpenTelemetry-Distro==0.48b0\n"),
            ("api/main.py", "print(1)\n"),
            ("pay/go.mod", "module pay\nrequire go.opentelemetry.io/otel v1.32.0\n"),
            ("billing/pom.xml", "<artifactId>opentelemetry-api</artifactId><groupId>io.opentelemetry</groupId>"),
            ("orders/Orders.csproj", "<PackageReference Include=\"OpenTelemetry.Extensions.Hosting\" />"),
            ("orders/Procfile", "web: dotnet run\n"),
            // Only the service's top level counts.
            ("nested/go.mod", "module nested\n"),
            ("nested/tools/go.mod", "require go.opentelemetry.io/otel v1.32.0\n"),
        ];
        for (path, text) in files {
            let p = dir.path().join(path);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, text).unwrap();
        }
        let otel: Vec<(String, bool)> = scan(dir.path()).into_iter().map(|s| (s.name, s.otel)).collect();
        let expect = [("api", true), ("billing", true), ("nested", false), ("orders", true), ("pay", true), ("plain", false), ("web", true)];
        assert_eq!(otel, expect.map(|(n, o)| (n.to_string(), o)));
    }

    fn scan_files(files: &[(&str, &str)]) -> Vec<DetectedService> {
        scan(workspace(files).path())
    }

    /// A temporary folder with these files in it.
    fn workspace(files: &[(&str, &str)]) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        for (path, text) in files {
            let p = dir.path().join(path);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, text).unwrap();
        }
        dir
    }

    /// The services in a workspace with these files, as `folder: default command`.
    fn listed(files: &[(&str, &str)]) -> Vec<String> {
        let dir = workspace(files);
        let mut list: Vec<String> = scan(dir.path())
            .into_iter()
            .map(|s| {
                let folder = crate::deps::rel_path(dir.path(), Path::new(&s.path));
                format!("{}: {}", if folder.is_empty() { "." } else { &folder }, s.default_command.unwrap_or("-".into()))
            })
            .collect();
        list.sort();
        list
    }

    const DEV: &str = r#"{"scripts":{"dev":"node ."}}"#;

    #[test]
    fn lists_the_services_below_a_workspace_that_is_one_itself() {
        let below = [
            ("api-gateway/package.json", DEV),
            ("Orders/go.mod", "module orders\n"),
            ("worker/main.py", "print(1)\n"),
            // Folders for services can be one too, and each has more in it.
            ("backend/package.json", DEV),
            ("backend/auth/package.json", DEV),
            ("services/pay/package.json", DEV),
            // As in any other service's folder.
            ("shop/package.json", DEV),
            ("shop/apps/web/package.json", DEV),
        ];
        let expected = [
            "Orders: go run .",
            "api-gateway: npm run dev",
            "backend/auth: npm run dev",
            "backend: npm run dev",
            "services/pay: npm run dev",
            "shop/apps/web: npm run dev",
            "shop: npm run dev",
            "worker: python main.py",
        ];
        for (own, command) in [
            (("docker-compose.yml", "services:\n  db:\n    image: postgres:16\n"), "docker compose up"),
            (("package.json", r#"{"devDependencies":{"husky":"^9","prettier":"^3"}}"#), "-"),
            (("Makefile", "up:\n\tdocker compose up\n"), "make up"),
            (("package.json", DEV), "npm run dev"),
        ] {
            let found = listed(&[&[own], &below[..]].concat());
            assert_eq!(found, [&[format!(".: {command}")], &expected.map(String::from)[..]].concat(), "{}", own.0);
        }
    }

    #[test]
    fn the_folders_of_a_single_repo_are_not_services() {
        let found = listed(&[
            ("requirements.txt", "fastapi\n"),
            // Modules of the service itself.
            ("app/main.py", "app = FastAPI()\n"),
            ("src/main.py", "print(1)\n"),
            ("scripts/run.py", "print(1)\n"),
            // Nothing to start.
            ("lib/package.json", r#"{"scripts":{"build":"tsc","test":"vitest"}}"#),
            ("sdk/pyproject.toml", "[project]\n"),
            ("core/Cargo.toml", "[package]\n"),
            ("core/src/lib.rs", ""),
            // Samples and tests, whatever they can do.
            ("docs/package.json", DEV),
            ("Examples/package.json", DEV),
            ("examples/shop/package.json", DEV),
            ("fixtures/package.json", DEV),
            ("sample/package.json", DEV),
            ("__tests__/package.json", DEV),
            ("test/package.json", DEV),
            ("tests/requirements.txt", "pytest\n"),
            ("tests/app.py", ""),
            ("e2e/package.json", DEV),
            // Skipped anywhere.
            ("node_modules/package.json", DEV),
            ("build/package.json", DEV),
            (".github/package.json", DEV),
            ("py-env/pyvenv.cfg", ""),
            ("py-env/app.py", ""),
            // These can be started.
            ("web/package.json", DEV),
            ("cli/Cargo.toml", "[package]\n"),
            ("cli/src/lib.rs", ""),
            ("cli/src/main.rs", "fn main() {}\n"),
        ]);
        assert_eq!(found, [".: uvicorn app.main:app --reload", "cli: cargo run", "web: npm run dev"]);
        for own in [("Makefile", "run:\n\tpython src/main.py\n"), ("package.json", DEV), ("compose.yaml", "")] {
            assert_eq!(listed(&[own, ("src/main.py", "print(1)\n"), ("scripts/run.py", ""), ("tools/app.py", "")]).len(), 1, "{}", own.0);
        }
    }

    #[test]
    fn the_libraries_of_a_java_or_go_build_are_not_services() {
        let java = [
            ("web/pom.xml", ""),
            ("web/src/main/java/io/shop/Web.java", "class Web { public static void main(String[] args) {} }"),
            ("jobs/build.gradle.kts", ""),
            ("jobs/src/main/kotlin/Jobs.kt", "fun main() {}"),
            ("common/pom.xml", ""),
            ("common/src/main/java/io/shop/Money.java", "class Money {}"),
            ("common/src/test/java/io/shop/Try.java", "class Try { static void main(String[] args) {} }"),
            ("buildSrc/build.gradle", ""),
            // Says itself how to start it.
            ("proxy/pom.xml", ""),
            ("proxy/Makefile", "run:\n\tdocker run proxy\n"),
        ];
        let programs = ["jobs: gradle bootRun", "proxy: make run", "web: mvn spring-boot:run"];
        assert_eq!(listed(&[&java[..], &[("pom.xml", "")]].concat()), [&[".: mvn spring-boot:run"], &programs[..]].concat());
        assert_eq!(listed(&[&java[..], &[("build.gradle", "")]].concat()), [&[".: gradle bootRun"], &programs[..]].concat());
        let go = [
            ("mail/go.mod", ""),
            ("mail/mail.go", "// Sends mail.\npackage main\n"),
            ("pay/go.mod", ""),
            ("pay/cmd/server/main.go", "package main\n"),
            ("sdk/go.mod", ""),
            ("sdk/sdk.go", "package sdk\n"),
        ];
        assert_eq!(listed(&[&go[..], &[("go.mod", "")]].concat()), [".: go run .", "mail: go run .", "pay: go run ."]);
        // A repo of its own is listed however it's built, because Auxin can't tell how it starts.
        let found = listed(&[&java[..], &go[..], &[("compose.yaml", "")]].concat());
        for name in ["common: mvn spring-boot:run", "buildSrc: gradle bootRun", "sdk: go run ."] {
            assert!(found.contains(&name.to_string()), "{found:?}");
        }
    }

    #[test]
    fn folders_found_before_are_still_found_whatever_they_are_called() {
        let files = [("services/docs/package.json", DEV), ("services/test/package.json", "{}"), ("e2e/package.json", DEV), ("team/api/package.json", DEV)];
        assert_eq!(listed(&files), ["e2e: npm run dev", "services/docs: npm run dev", "services/test: -", "team/api: npm run dev"]);
        let with_compose = [&files[..], &[("compose.yaml", "")]].concat();
        assert_eq!(listed(&with_compose), [".: docker compose up", "services/docs: npm run dev", "services/test: -", "team/api: npm run dev"]);
    }

    #[test]
    fn a_compose_file_alone_hides_no_services_below_it() {
        // All of these were found without the compose files.
        let below =
            [("team/billing/package.json", DEV), ("src/Orders/go.mod", "module orders\n"), ("shop/api/package.json", DEV), ("shop/web/package.json", DEV)];
        let services = ["shop/api: npm run dev", "shop/web: npm run dev", "src/Orders: go run .", "team/billing: npm run dev"];
        assert_eq!(listed(&below), services);
        for name in COMPOSE_FILES {
            let shop = format!("shop/{name}");
            let mut with_shop = services.map(String::from).to_vec();
            with_shop.insert(2, "shop: docker compose up".into());
            assert_eq!(listed(&[&below[..], &[(shop.as_str(), "")]].concat()), with_shop, "{name}");
            let with_both = [&[".: docker compose up".to_string()], &with_shop[..]].concat();
            assert_eq!(listed(&[&below[..], &[(shop.as_str(), ""), (name, "")]].concat()), with_both, "{name}");
        }
        // What is in a repo with code of its own is part of it, and what can't be started isn't listed next to a compose file.
        let repo = [("package.json", DEV), ("compose.yml", ""), ("src/Orders/package.json", DEV)];
        assert_eq!(listed(&repo), [".: npm run dev"]);
        let odd = [("shop/compose.yml", ""), ("shop/lib/package.json", "{}"), ("shop/tests/package.json", DEV), ("shop/services/api/package.json", DEV)];
        assert_eq!(listed(&odd), ["shop/services/api: npm run dev", "shop: docker compose up"]);
    }

    #[test]
    fn finds_a_compose_file_by_each_name_that_compose_knows() {
        for name in ["compose.yaml", "compose.yml", "docker-compose.yaml", "docker-compose.yml"] {
            assert_eq!(listed(&[(&format!("infra/{name}"), "services: {}\n")]), ["infra: docker compose up"], "{name}");
        }
        assert!(listed(&[("infra/compose.json", "{}"), ("other/my-compose.yml", "")]).is_empty());
    }

    #[test]
    fn suggests_make_targets_that_may_run_for_long_without_taking_one_for_the_default() {
        const TARGETS: &str = "PORT := 80\nbuild: gen\nstop-server:\ndev-down:\nserver-logs:\nworker:\nmigrate-watch: gen\nrun_api:\nrun-tests:\nupdate:\nserver:\n\tgo run .\nfmt:\nlint-watch:\n";
        let found = scan_files(&[
            ("api/Makefile", &format!("dev:\n{TARGETS}")),
            ("jobs/Makefile", TARGETS),
            ("jobs/go.mod", "module jobs\n"),
            ("lib/Makefile", TARGETS),
            ("lib/pyproject.toml", "[project]\n"),
            // None of these says that there is a service.
            ("tools/Makefile", TARGETS),
        ]);
        let of =
            |s: &DetectedService| (s.name.clone(), s.default_command.clone(), s.suggestions.iter().map(|c| c.command.clone()).collect::<Vec<_>>().join(", "));
        let row = |name: &str, default: Option<&str>, all: &str| (name.to_string(), default.map(String::from), all.to_string());
        assert_eq!(
            found.iter().map(of).collect::<Vec<_>>(),
            [
                row("api", Some("make dev"), "make dev, make worker, make migrate-watch, make run_api, make server"),
                row("jobs", Some("go run ."), "go run ., make worker, make migrate-watch, make run_api, make server"),
                row("lib", None, "make worker, make migrate-watch, make run_api, make server"),
            ]
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_link_to_a_folder_that_is_listed_adds_no_second_entry() {
        let dir = workspace(&[("package.json", DEV), ("services/api/package.json", DEV), ("web/package.json", DEV)]);
        for (to, link) in [("services/api", "api"), (".", "current"), ("web", "a-web")] {
            std::os::unix::fs::symlink(dir.path().join(to), dir.path().join(link)).unwrap();
        }
        let names: Vec<String> = scan(dir.path()).into_iter().map(|s| crate::deps::rel_path(dir.path(), Path::new(&s.path))).collect();
        assert!(names.len() == 3 && names.contains(&"services/api".into()) && names.contains(&"web".into()), "{names:?}");
    }

    #[test]
    fn detects_the_langfuse_sdk() {
        let found = scan_files(&[
            ("agent/package.json", r#"{"scripts":{"dev":"node ."},"dependencies":{"@langfuse/otel":"^6"}}"#),
            ("chat/package.json", r#"{"scripts":{"dev":"node ."},"devDependencies":{"langfuse":"^3"}}"#),
            ("plain/package.json", r#"{"scripts":{"dev":"node ."},"dependencies":{"langfuse-lookalike":"1"},"description":"no langfuse here"}"#),
            ("planner/requirements.txt", "fastapi\nLangfuse[openai]>=3\n"),
            ("rag/pyproject.toml", "[project]\ndependencies = [\"langfuse>=4\"]\n"),
            // Its kind is "procfile", which doesn't say the language.
            ("web/Procfile", "web: node .\n"),
            ("web/package.json", r#"{"dependencies":{"@langfuse/otel":"^6"}}"#),
            ("worker/requirements.txt", "fastapi\n"),
        ]);
        let langfuse: Vec<(&str, bool, bool)> = found.iter().map(|s| (s.name.as_str(), s.langfuse, s.langfuse_js)).collect();
        assert_eq!(
            langfuse,
            [
                ("agent", true, true),
                ("chat", true, true),
                ("plain", false, false),
                ("planner", true, false),
                ("rag", true, false),
                ("web", true, true),
                ("worker", false, false),
            ]
        );
    }

    #[test]
    fn notices_a_services_own_langfuse_settings_without_exposing_its_keys() {
        const SDK: &str = "langfuse>=3\n";
        let found = scan_files(&[
            ("both/requirements.txt", SDK),
            (
                "both/.env",
                "LANGFUSE_HOST=http://old.example\nLANGFUSE_BASE_URL=\"http://langfuse.example\"\nLANGFUSE_PUBLIC_KEY=pk-1\nLANGFUSE_SECRET_KEY=sk-1\n",
            ),
            // Half a pair is still theirs: a placeholder must not be mixed into it.
            ("half/requirements.txt", SDK),
            ("half/.env.local", "export LANGFUSE_SECRET_KEY='sk-1'\n"),
            // A template that was never filled in has no keys.
            ("template/requirements.txt", SDK),
            ("template/.env", "LANGFUSE_PUBLIC_KEY=\nLANGFUSE_SECRET_KEY=\"\"\n# LANGFUSE_SECRET_KEY=sk-1\nLANGFUSE_HOST=http://localhost:3000\n"),
        ]);
        let url = |k: &str, v: &str| (k.to_string(), v.to_string());
        let own: Vec<_> = found.iter().map(|s| (s.name.as_str(), s.langfuse_keys, &s.langfuse_urls[..])).collect();
        assert_eq!(
            own,
            [
                ("both", true, &[url("LANGFUSE_BASE_URL", "http://langfuse.example"), url("LANGFUSE_HOST", "http://old.example")][..]),
                ("half", true, &[]),
                ("template", false, &[url("LANGFUSE_HOST", "http://localhost:3000")]),
            ]
        );
        let sent = serde_json::to_string(&found).unwrap();
        assert!(!sent.contains("pk-1") && !sent.contains("sk-1"), "{sent}");
    }

    #[test]
    fn suggests_commands_that_the_systems_own_shell_runs() {
        let found = scan_files(&[
            ("gradle/build.gradle", ""),
            ("gradle/gradlew", ""),
            ("maven/pom.xml", ""),
            ("maven/mvnw", ""),
            ("rails/Gemfile", ""),
            ("rails/config.ru", ""),
        ]);
        let commands: Vec<_> = found.iter().map(|s| s.default_command.as_deref().unwrap()).collect();
        let expected = if cfg!(windows) {
            [r".\gradlew bootRun", r".\mvnw spring-boot:run", "ruby bin/rails server"]
        } else {
            ["./gradlew bootRun", "./mvnw spring-boot:run", "bin/rails server"]
        };
        assert_eq!(commands, expected);
    }

    #[test]
    fn finds_the_env_file_that_sets_a_variable() {
        let dir = workspace(&[
            (".env", "PYTHONPATH=libs\nTOP=1\n"),
            ("api/.env", "PYTHONPATH=src\nEMPTY=\n"),
            ("api/.env.local", "PORT=4000\n"),
            ("api/config/dev.env", "PYTHONPATH=dev\nNODE_OPTIONS=--no-warnings\n"),
            ("api/config/local", "NODE_OPTIONS=--no-warnings\n"),
            ("api/env/dev", "NODE_OPTIONS=--no-warnings\n"),
            ("api/.venv/bin/serve", "NODE_OPTIONS=--no-warnings\n"),
            ("api/start.sh", "NODE_OPTIONS=--no-warnings\n"),
            ("api/dev-env/start.sh", "export NODE_OPTIONS=\"$NODE_OPTIONS --max-old-space-size=4096\"\nnode .\n"),
            ("api/dev-env/start", "#!/bin/sh\nexport NODE_OPTIONS=\"$NODE_OPTIONS --max-old-space-size=4096\"\nnode .\n"),
        ]);
        let api = dir.path().join("api");
        let found = |command: &str, key: &str| {
            let file = env_file_with(&api, command, key)?;
            Some(crate::deps::rel_path(dir.path(), &file))
        };
        assert_eq!(found("python app.py", "PYTHONPATH").as_deref(), Some("api/.env"));
        assert_eq!(found("python app.py", "TOP").as_deref(), Some(".env"));
        assert_eq!(found("python app.py", "EMPTY"), None);
        // A file that the start command names, in any of the ways to write that.
        for command in ["node --env-file=config/dev.env app.js", "uv run --env-file config/dev.env python app.py", "dotenv -e 'config/dev.env' -- node ."] {
            assert_eq!(found(command, "NODE_OPTIONS").as_deref(), Some("api/config/dev.env"), "{command}");
        }
        // Whatever it is called, when it's given as one. Without that, it has to look like one.
        for command in [
            "node --env-file=config/local app.js",
            "uv run --env-file config/local python app.py",
            "node --env-file-if-exists 'config/local' .",
            "uv run --env-file=\"config/local\" python app.py",
            // By default, unless a variable says otherwise.
            "node --env-file=${ENV_FILE:-config/local} app.js",
            "node --env-file=\"${ENV_FILE-config/local}\" app.js",
            "uv run --env-file ${ENV_FILE:=config/local} python app.py",
            "node --env-file=${CONFIG:-config}/${STAGE:-local} app.js",
            "node --env-file=${ENV_FILE:-${LOCAL_ENV_FILE:-config/local}} app.js",
        ] {
            assert_eq!(found(command, "NODE_OPTIONS").as_deref(), Some("api/config/local"), "{command}");
        }
        for command in ["python app.py config/local", ".venv/bin/serve"] {
            assert_eq!(found(command, "NODE_OPTIONS"), None, "{command}");
        }
        assert_eq!(found("dotenv -e env/dev -- node .", "NODE_OPTIONS").as_deref(), Some("api/env/dev"));
        for command in ["sh ./start.sh", "sh dev-env/start.sh", "./dev-env/start"] {
            assert_eq!(found(command, "NODE_OPTIONS"), None, "what a script sets isn't in its env file: {command}");
        }
    }

    #[test]
    fn finds_the_env_file_that_a_script_names() {
        const SETS: &str = "NODE_OPTIONS=--no-warnings\n";
        let dir = workspace(&[
            ("npm/config/dev.env", SETS),
            ("npm/package.json", r#"{"scripts":{"dev":"npm run js","js":"dotenv -e \"config/dev.env\" -- node ."}}"#),
            ("make/config/dev.env", SETS),
            ("make/Makefile", "FILE ?= config/dev.env\ndev: py\npy:\n\t@uv run --env-file $(FILE) python app.py\n"),
            ("shell/config/dev.env", SETS),
            ("shell/scripts/dev.sh", "#!/bin/sh\nset -e; (node --env-file=config/dev.env)\n"),
            ("make-default/config/dev.env", "PORT=4000\n"),
            ("make-default/config/local", SETS),
            ("make-default/Makefile", "dev:\n\t@node --env-file=$${ENV_FILE:-config/local} .\n"),
            ("default/config/dev.env", SETS),
            ("default/start.sh", "ENV_FILE=\"${ENV_FILE:-config/dev.env}\"\nexec node --env-file=\"$ENV_FILE\" .\n"),
            // Each runs the next, and the last one the first.
            ("chain/config/dev.env", SETS),
            ("chain/Makefile", "dev:\n\t@npm run dev\n"),
            ("chain/package.json", r#"{"scripts":{"dev":"./dev.sh"}}"#),
            ("chain/dev.sh", "make dev || node --env-file=config/dev.env .\n"),
            // Named, but not by a script.
            ("listed/template.env", SETS),
            ("listed/package.json", r#"{"files":["template.env"],"scripts":{"dev":"node ."}}"#),
            ("broken/dev.env", SETS),
            ("broken/package.json", "dev.env"),
        ]);
        let found = |folder: &str, command: &str| {
            let file = env_file_with(&dir.path().join(folder), command, "NODE_OPTIONS")?;
            Some(crate::deps::rel_path(&dir.path().join(folder), &file))
        };
        for (folder, command) in [
            ("npm", "npm run dev"),
            ("npm", "PORT=4000 yarn dev"),
            ("npm", "node --run dev"),
            ("make", "make dev"),
            ("shell", "./scripts/dev.sh"),
            ("shell", "bash 'scripts/dev.sh' --fast"),
            ("default", "sh start.sh"),
            ("chain", "make dev"),
        ] {
            assert_eq!(found(folder, command).as_deref(), Some("config/dev.env"), "{command} in {folder}");
        }
        assert_eq!(found("make-default", "make dev").as_deref(), Some("config/local"));
        // None of these runs a script that names one.
        for (folder, command) in [("npm", "node ."), ("make", "python app.py"), ("shell", "make dev"), ("listed", "npm run dev"), ("broken", "npm run dev")] {
            assert_eq!(found(folder, command), None, "{command} in {folder}");
        }
    }

    /// The .env blocks from Langfuse's own docs, and other ways of writing one that dotenv, Node and
    /// python-dotenv all read the same.
    #[test]
    fn reads_env_files_as_their_loaders_do() {
        let dir = workspace(&[
            (
                ".env",
                r#"LANGFUSE_SECRET_KEY = "sk-lf-1"
LANGFUSE_PUBLIC_KEY="pk-lf-1" # from the project's settings
LANGFUSE_BASE_URL = "https://us.cloud.langfuse.com" # US region
LANGFUSE_HOST=http://localhost:3000	# local
export   OTEL_SERVICE_NAME = 'team #1' # quoted
TWICE=first
TWICE=second
CLEARED=first
CLEARED=
COMMENT_ONLY= # your key here
QUOTED_EMPTY = "" # your key here
HASH_INSIDE=a#b
KEY_LONGER = 1
PORT = 4000 # local
"#,
            ),
            (".env.local", "CLEARED=\nPORT=\n"),
        ]);
        let var = |key: &str| env_var(dir.path(), key);
        let some = |v: &str| Some(v.to_string());
        assert_eq!(var("LANGFUSE_SECRET_KEY"), some("sk-lf-1"));
        assert_eq!(var("LANGFUSE_PUBLIC_KEY"), some("pk-lf-1"));
        assert_eq!(var("LANGFUSE_BASE_URL"), some("https://us.cloud.langfuse.com"));
        assert_eq!(var("LANGFUSE_HOST"), some("http://localhost:3000"));
        assert_eq!(var("OTEL_SERVICE_NAME"), some("team #1"));
        assert_eq!(var("TWICE"), some("second"));
        // The one they differ on: dotenv and Node end the value at any #, python-dotenv only after a space.
        assert_eq!(var("HASH_INSIDE"), some("a#b"));
        for unset in ["CLEARED", "COMMENT_ONLY", "QUOTED_EMPTY", "KEY", "MISSING"] {
            assert_eq!(var(unset), None, "{unset}");
        }
        assert_eq!(port_from_env_file(dir.path()), Some(4000));
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_with_a_named_pipe_is_scanned() {
        let dir = workspace(&[("api/package.json", r#"{"scripts":{"dev":"node ."}}"#)]);
        let pipe = std::ffi::CString::new(dir.path().join("api/.env").to_str().unwrap()).unwrap();
        assert_eq!(unsafe { libc::mkfifo(pipe.as_ptr(), 0o600) }, 0);
        let (tell, told) = std::sync::mpsc::channel();
        std::thread::spawn(move || tell.send(scan(dir.path()).len()));
        assert_eq!(told.recv_timeout(std::time::Duration::from_secs(5)), Ok(1));
    }

    #[test]
    fn langfuse_settings_in_the_shell_count_as_the_services_own() {
        let dir = workspace(&[
            ("agent/requirements.txt", "langfuse>=3\n"),
            ("own/requirements.txt", "langfuse>=3\n"),
            ("own/.env", "LANGFUSE_HOST=http://own.example\n"),
            ("plain/requirements.txt", "fastapi\n"),
            ("preferred/requirements.txt", "langfuse>=3\n"),
            ("preferred/.env", "LANGFUSE_BASE_URL=http://preferred.example\n"),
        ]);
        let var = |k: &str, v: &str| (k.to_string(), v.to_string());
        let with = |shell: &[(String, String)]| {
            let mut found = scan(dir.path());
            add_shell_langfuse(&mut found, || shell);
            found.into_iter().map(|s| (s.name, s.langfuse_keys, s.langfuse_urls)).collect::<Vec<_>>()
        };
        let row = |name: &str, keys: bool, urls: &[(&str, &str)]| (name.to_string(), keys, urls.iter().map(|(k, v)| var(k, v)).collect::<Vec<_>>());

        assert_eq!(
            with(&[var("LANGFUSE_PUBLIC_KEY", "pk-1"), var("LANGFUSE_HOST", "http://shell.example")]),
            [
                row("agent", true, &[("LANGFUSE_HOST", "http://shell.example")]),
                // Both set LANGFUSE_HOST: .env loaders keep the shell's.
                row("own", true, &[("LANGFUSE_HOST", "http://shell.example")]),
                row("plain", false, &[]),
                // Different variables: the SDK sees both.
                row("preferred", true, &[("LANGFUSE_BASE_URL", "http://preferred.example"), ("LANGFUSE_HOST", "http://shell.example")]),
            ]
        );
        assert_eq!(with(&[var("LANGFUSE_PUBLIC_KEY", ""), var("PATH", "/bin")])[0], row("agent", false, &[]));
    }

    /// Which files count was checked with python-dotenv 1.2 and dotenv 18.
    #[test]
    fn finds_the_langfuse_settings_load_dotenv_would_take_from_a_folder_above() {
        const SDK: &str = "langfuse>=3\n";
        let dir = workspace(&[
            (".env", "LANGFUSE_PUBLIC_KEY=pk-1\nLANGFUSE_SECRET_KEY=sk-1\nLANGFUSE_HOST=http://mine.example\n"),
            // load_dotenv() reads only .env.
            (".env.local", "LANGFUSE_BASE_URL=http://not-read.example\n"),
            ("agent/requirements.txt", SDK),
            ("team/deep/requirements.txt", SDK),
            ("team/deep/.env.local", "PORT=4000\n"),
            // The search ends at the first .env, whatever is in it.
            ("own/requirements.txt", SDK),
            ("own/.env", "PORT=4001\n"),
            // JavaScript's loaders look only in the service's folder.
            ("web/package.json", r#"{"dependencies":{"@langfuse/otel":"^6"}}"#),
        ]);
        let var = |k: &str, v: &str| (k.to_string(), v.to_string());
        let with = |root: &str, shell: &[(String, String)]| {
            let mut found = scan(&dir.path().join(root));
            add_shell_langfuse(&mut found, || shell);
            found.into_iter().map(|s| (s.name, s.langfuse_keys, s.langfuse_urls)).collect::<Vec<_>>()
        };
        let row = |name: &str, keys: bool, urls: &[(&str, &str)]| (name.to_string(), keys, urls.iter().map(|(k, v)| var(k, v)).collect::<Vec<_>>());
        let mine = [("LANGFUSE_HOST", "http://mine.example")];

        assert_eq!(with("", &[]), [row("agent", true, &mine), row("deep", true, &mine), row("own", false, &[]), row("web", false, &[])]);
        // A folder added on its own is still part of the same project.
        assert_eq!(with("agent", &[]), [row("agent", true, &mine)]);
        assert_eq!(with("agent", &[var("LANGFUSE_HOST", "http://shell.example")]), [row("agent", true, &[("LANGFUSE_HOST", "http://shell.example")])]);
    }

    /// Reading the login shell's variables can take seconds, so other workspaces must not wait for it.
    #[test]
    fn does_not_ask_the_shell_unless_a_service_uses_langfuse() {
        let mut found = scan_files(&[("api/requirements.txt", "fastapi\n")]);
        add_shell_langfuse(&mut found, || panic!("asked the shell"));
        assert_eq!(found.len(), 1);
    }
}
