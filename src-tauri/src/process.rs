//! Process supervision: spawns service commands in their own process group,
//! streams their output to the UI in batches, and makes sure nothing outlives
//! the app.

#[cfg(windows)]
use crate::job;
use crate::langfuse_proxy::Proxies;
use crate::no_proxy;
use crate::otel::OtelState;
use crate::scan::{env_file_with, file_var};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Runtime, Wry};
use tokio::sync::oneshot;

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartSpec {
    pub id: String,
    pub command: String,
    pub cwd: String,
    #[serde(default)]
    pub env: Vec<(String, String)>,
    pub venv: Option<String>,
    /// Have it say when its spans begin, with a file of Auxin's that Node or Python loads into it.
    #[serde(default)]
    pub live_helper: bool,
}

/// Node and Python take files, so these are written to Auxin's own folder. They stay there, because a
/// program that a service left running may still start others with them.
const NODE_HELPER: &str = include_str!("../helpers/node/auxin-live.cjs");
const PYTHON_HELPER: &str = include_str!("../helpers/python/sitecustomize.py");

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogLine {
    pub id: String,
    pub stream: &'static str,
    pub text: String,
    pub ts: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusEvent {
    pub id: String,
    /// running | stopping | stopped | exited | crashed
    pub status: &'static str,
    pub pid: Option<u32>,
    pub code: Option<i32>,
    pub ts: u64,
}

/// How long a service that was told to stop may take.
const KILL_AFTER: Duration = Duration::from_secs(5);

/// A line for a service, and who to tell how writing it went.
type Line = (String, oneshot::Sender<std::io::Result<()>>);

struct Running {
    pid: u32,
    /// Its input ends when this is dropped.
    input: Option<Sender<Line>>,
    /// It's told so only once: many programs take a second SIGTERM as an order to quit without cleaning up.
    stop_requested: Arc<AtomicBool>,
}

pub struct Manager<R: Runtime = Wry> {
    procs: Mutex<HashMap<String, Running>>,
    /// What services have left running that ended by themselves. Auxin lets it be until it quits.
    left: Mutex<Vec<Running>>,
    /// Nothing may start any more: nobody would stop it.
    closing: AtomicBool,
    log_tx: Sender<LogLine>,
    app: AppHandle<R>,
    /// Where the start helpers are written.
    helpers: Option<PathBuf>,
}

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

impl<R: Runtime> Manager<R> {
    pub fn new(app: AppHandle<R>) -> Self {
        let (log_tx, log_rx) = mpsc::channel();
        let emitter = app.clone();
        thread::spawn(move || flush_logs(emitter, log_rx));
        // Resolve the login-shell environment early so the first start is fast.
        thread::spawn(|| {
            shell_env();
        });
        let helpers = app.path().app_data_dir().ok().map(|d| d.join("helpers"));
        Self { procs: Mutex::default(), left: Mutex::default(), closing: AtomicBool::new(false), log_tx, app, helpers }
    }

    /// What makes a service's programs load the start helpers. Nothing while the receiver is off. It gets both,
    /// because a script or a Makefile can start Node and Python alike.
    fn live_env(&self, spec: &StartSpec) -> Result<Vec<(&'static str, String)>, String> {
        let port = self.app.try_state::<Arc<OtelState>>().and_then(|otel| otel.status().port);
        let (true, Some(port)) = (spec.live_helper, port) else { return Ok(vec![]) };
        let helpers = self.helpers.as_ref().ok_or("Auxin has no folder of its own")?;
        let (node, python) = (helpers.join("node/auxin-live.cjs"), helpers.join("python"));
        for (file, text) in [(&node, NODE_HELPER), (&python.join("sitecustomize.py"), PYTHON_HELPER)] {
            write_helper(file, text).map_err(|e| format!("{}: {e}", file.display()))?;
        }

        // Spans that go to Langfuse through Auxin arrive as well.
        let proxies = self.app.try_state::<Proxies>().map(|p| p.ports()).unwrap_or_default();
        let ports: Vec<String> = [port].into_iter().chain(proxies).map(|p| p.to_string()).collect();
        let own = |name: &str| own_var(spec, name);
        let mut env = vec![("AUXIN_LIVE_PORTS", ports.join(","))];
        for (name, language, value) in [
            ("NODE_OPTIONS", "Node", node_options(own("NODE_OPTIONS").unwrap_or_default(), &node)),
            // Python runs only the first `sitecustomize` it finds. The helper takes its folder off again and runs the next one.
            ("PYTHONPATH", "Python", with_first(&python, own("PYTHONPATH").unwrap_or_default())),
        ] {
            // Loaders of .env files leave a variable alone that is set already, so setting it here would take the
            // file's value away. Setting it to that value and more would be wrong where nothing loads the file.
            let file = if own(name).is_none() { env_file_with(Path::new(&spec.cwd), &spec.command, name) } else { None };
            match file {
                Some(file) => {
                    let sets = format!("{} sets {name}, so its {language} steps won't show while they run.", file.display());
                    self.note(&spec.id, format!("{sets} To see them, set {name} under Environment variables in Auxin too."));
                }
                None => env.push((name, value)),
            }
        }
        Ok(env)
    }

    /// Adds a line of Auxin's own to a service's log.
    fn note(&self, id: &str, text: String) {
        let _ = self.log_tx.send(LogLine { id: id.into(), stream: "system", text, ts: now_ms() });
    }

    pub fn start(&self, spec: StartSpec) -> Result<u32, String> {
        if !std::path::Path::new(&spec.cwd).is_dir() {
            return Err(format!("folder not found: {}", spec.cwd));
        }

        let mut cmd = shell_command(&spec.command);
        cmd.current_dir(&spec.cwd)
            .env_clear()
            .envs(shell_env().iter().cloned())
            .env("FORCE_COLOR", "1")
            .env("CLICOLOR_FORCE", "1")
            .env("PYTHONUNBUFFERED", "1")
            .env("TERM", "xterm-256color")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Some(venv) = &spec.venv {
            let programs = Path::new(venv).join(if cfg!(windows) { "Scripts" } else { "bin" });
            let path = find_var(shell_env(), "PATH").unwrap_or_default();
            cmd.env("VIRTUAL_ENV", venv).env("PATH", with_first(&programs, path)).env_remove("PYTHONHOME");
        }
        for (k, v) in &spec.env {
            if !k.trim().is_empty() {
                cmd.env(k.trim(), v);
            }
        }
        // Loaders of .env files leave a variable alone that is set already, so what the file has goes into it too.
        let from_file = |name: &str| file_var(&env_file_with(Path::new(&spec.cwd), &spec.command, name)?, name);
        let own = |name: &str| own_var(&spec, name).map(String::from).or_else(|| from_file(name));
        cmd.envs(no_proxy::direct(spec.env.iter().map(|(k, v)| (k.trim(), v.as_str())), own));
        match self.live_env(&spec) {
            Ok(env) => _ = cmd.envs(env),
            Err(e) => self.note(&spec.id, format!("Its steps won't show while they run this time: {e}")),
        }
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            // Own process group, so stopping kills the whole tree (npm -> node, etc.).
            cmd.process_group(0);
        }

        // Only now, because reading files can take any time, and stopping and quitting wait for this.
        let mut procs = self.procs.lock().unwrap();
        if let Some(r) = procs.get(&spec.id) {
            return Err(format!("already running (pid {})", r.pid));
        }
        if self.closing.load(Ordering::SeqCst) {
            return Err("Auxin is closing".into());
        }
        let mut child: Child = without_window(&mut cmd).spawn().map_err(|e| format!("could not start: {e}"))?;
        #[cfg(windows)]
        job::hold(&child);
        let pid = child.id();
        let stop_requested = Arc::new(AtomicBool::new(false));

        if let Some(out) = child.stdout.take() {
            pipe_lines(out, spec.id.clone(), "stdout", self.log_tx.clone());
        }
        if let Some(err) = child.stderr.take() {
            pipe_lines(err, spec.id.clone(), "stderr", self.log_tx.clone());
        }
        procs.insert(spec.id.clone(), Running { pid, input: child.stdin.take().map(write_lines), stop_requested: stop_requested.clone() });
        drop(procs);

        self.emit_status(&spec.id, "running", Some(pid), None);
        self.note(&spec.id, format!("$ {}", spec.command));

        let app = self.app.clone();
        let id = spec.id.clone();
        thread::spawn(move || {
            let status = child.wait();
            let manager = app.state::<Arc<Manager<R>>>();
            // A shell ends as soon as it's told to, while what it started may still be cleaning up. Until that is over,
            // it's stopping, so that it gets the time for it and is killed if it doesn't end. One that can't even be
            // killed doesn't keep it so for ever.
            let limit = Instant::now() + KILL_AFTER + Duration::from_secs(1);
            let stopped = loop {
                let mut procs = manager.procs.lock().unwrap();
                let (stopped, remains) = (stop_requested.load(Ordering::SeqCst), group_remains(pid));
                if !(stopped && remains && Instant::now() < limit) {
                    // Under the same lock, so that quitting finds it in one place or the other.
                    if let Some(ended) = procs.remove(&id).filter(|_| remains) {
                        manager.left.lock().unwrap().push(Running { input: None, ..ended });
                    }
                    break stopped;
                }
                drop(procs);
                thread::sleep(Duration::from_millis(50));
            };
            let code = status.as_ref().ok().and_then(|s| s.code());
            let state = if stopped {
                "stopped"
            } else if code == Some(0) {
                "exited"
            } else {
                "crashed"
            };
            let note = match (state, code) {
                ("stopped", _) => "Stopped".to_string(),
                (_, Some(c)) => format!("Process exited with code {c}"),
                _ => "Process was terminated by a signal".to_string(),
            };
            manager.note(&id, note);
            manager.emit_status(&id, state, None, code);

            // Once all of it has ended, the system can give its id to another program, which isn't Auxin's to end.
            while is_left(pid) {
                thread::sleep(Duration::from_secs(1));
            }
            manager.left.lock().unwrap().retain(|r| r.pid != pid);
            // Until here, as Windows keeps the id only for as long as somebody holds on to the process.
            drop(child);
        });
        Ok(pid)
    }

    pub fn stop(&self, id: &str) -> Result<(), String> {
        let pid = {
            let procs = self.procs.lock().unwrap();
            let r = procs.get(id).ok_or("not running")?;
            if r.stop_requested.swap(true, Ordering::SeqCst) {
                return Ok(());
            }
            r.pid
        };
        self.emit_status(id, "stopping", Some(pid), None);
        terminate_group(pid);
        #[cfg(windows)]
        self.end_input(|service| service == id);
        // Escalate if it ignores SIGTERM.
        let app = self.app.clone();
        let id = id.to_string();
        thread::spawn(move || {
            thread::sleep(KILL_AFTER);
            let manager = app.state::<Arc<Manager<R>>>();
            let still = manager.procs.lock().unwrap().get(&id).map(|r| r.pid) == Some(pid);
            if still {
                kill_group(pid);
            }
        });
        Ok(())
    }

    /// Sends a service a line, after those sent before. Waits until it's written, for which the service may have to read
    /// what is there first.
    pub async fn send_input(&self, id: &str, text: &str) -> Result<(), String> {
        let (tell, told) = oneshot::channel();
        {
            let procs = self.procs.lock().unwrap();
            let input = procs.get(id).ok_or("not running")?.input.as_ref().ok_or("input is closed")?;
            input.send((format!("{text}\n"), tell)).map_err(|_| "input is closed")?;
        }
        told.await.map_err(|_| "input is closed")?.map_err(|e| e.to_string())
    }

    pub fn running(&self) -> Vec<(String, u32)> {
        self.procs.lock().unwrap().iter().map(|(k, r)| (k.clone(), r.pid)).collect()
    }

    /// Every process group that Auxin has to end when it quits, and whether it was told to stop.
    fn groups(&self) -> Vec<(u32, Arc<AtomicBool>)> {
        let procs = self.procs.lock().unwrap();
        let left = self.left.lock().unwrap();
        procs.values().chain(left.iter().filter(|r| is_left(r.pid))).map(|r| (r.pid, r.stop_requested.clone())).collect()
    }

    /// Called on app exit: SIGTERM every group, give them a moment, then SIGKILL.
    pub fn shutdown_all(&self) {
        self.closing.store(true, Ordering::SeqCst);
        for (pid, stop_requested) in self.groups() {
            if !stop_requested.swap(true, Ordering::SeqCst) {
                terminate_group(pid);
            }
        }
        #[cfg(windows)]
        self.end_input(|_| true);
        let deadline = Instant::now() + Duration::from_millis(2500);
        while Instant::now() < deadline && !self.groups().is_empty() {
            thread::sleep(Duration::from_millis(100));
        }
        for (pid, _) in self.groups() {
            kill_group(pid);
        }
    }

    /// After a Ctrl-C, cmd asks whether to go on with a script such as npm's. It doesn't wait for an answer if there is
    /// nothing more to read.
    #[cfg(windows)]
    fn end_input(&self, of: impl Fn(&str) -> bool) {
        for (_, r) in self.procs.lock().unwrap().iter_mut().filter(|(id, _)| of(id)) {
            r.input = None;
        }
    }

    fn emit_status(&self, id: &str, status: &'static str, pid: Option<u32>, code: Option<i32>) {
        let _ = self.app.emit("auxin://status", StatusEvent { id: id.to_string(), status, pid, code, ts: now_ms() });
    }
}

use tauri::Manager as _;

/// What the service would get for this variable: its own, or else the shell's.
fn own_var<'a>(spec: &'a StartSpec, name: &str) -> Option<&'a str> {
    find_var(spec.env.iter().rev().chain(shell_env()), name)
}

/// On Windows, a name's case doesn't count: what everyone calls PATH is "Path" there.
fn find_var<'a>(vars: impl IntoIterator<Item = &'a (String, String)>, name: &str) -> Option<&'a str> {
    let is_it = |k: &str| if cfg!(windows) { k.eq_ignore_ascii_case(name) } else { k == name };
    vars.into_iter().find(|(k, _)| is_it(k.trim())).map(|(_, v)| v.as_str())
}

/// Writes a start helper unless it is there already. In one step, as other programs may be loading it.
fn write_helper(file: &Path, text: &str) -> std::io::Result<()> {
    // Services of a group start at the same moment, and all would write the same temporary file.
    static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
    let _one_at_a_time = ONE_AT_A_TIME.lock().unwrap();
    if std::fs::read(file).is_ok_and(|now| now == text.as_bytes()) {
        return Ok(());
    }
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = file.with_extension("tmp");
    std::fs::write(&tmp, text)?;
    std::fs::rename(&tmp, file)
}

/// `own`, a value for `NODE_OPTIONS`, with `helper` loaded before everything it asks for. Next.js reads the value too,
/// and passes only one `--require` on to its server. It joins two paths into one that doesn't exist, unless all but
/// the last are written with a `=`, so in this order it keeps the service's own.
fn node_options(own: &str, helper: &Path) -> String {
    let path = helper.to_string_lossy();
    // Node splits the value at spaces. Only inside quotes does a backslash escape what follows it.
    let path = if path.contains([' ', '"']) { format!("\"{}\"", path.replace('\\', "\\\\").replace('"', "\\\"")) } else { path.into_owned() };
    format!("--require={path} {own}").trim_end().to_string()
}

/// `own`, a value for `PATH` or the like, with this folder before everything in it.
fn with_first(folder: &Path, own: &str) -> String {
    let sep = if cfg!(windows) { ";" } else { ":" };
    let folder = folder.to_string_lossy();
    if own.is_empty() { folder.into_owned() } else { format!("{folder}{sep}{own}") }
}

/// For a program that nobody is to see: Windows opens a window for each one that an app without a console starts.
pub fn without_window(command: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        std::os::windows::process::CommandExt::creation_flags(command, CREATE_NO_WINDOW);
    }
    command
}

fn shell_command(command: &str) -> Command {
    #[cfg(unix)]
    {
        let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into());
        let mut c = Command::new(shell);
        c.arg("-c").arg(command);
        c
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let mut c = Command::new("cmd");
        // As it was typed: `arg` would put a backslash before each quote in it, which cmd takes for part of the command.
        // With /S, cmd takes off the outer quotes and no others. /D is for no AutoRun, as that is for terminals.
        c.raw_arg(format!("/D /S /C \"{command}\""));
        c
    }
}

#[cfg(unix)]
fn terminate_group(pid: u32) {
    unsafe {
        libc::kill(-(pid as i32), libc::SIGTERM);
    }
}

#[cfg(unix)]
fn kill_group(pid: u32) {
    unsafe {
        libc::kill(-(pid as i32), libc::SIGKILL);
    }
}

/// Whether any of the processes a service started is left.
#[cfg(unix)]
fn group_remains(pid: u32) -> bool {
    unsafe { libc::kill(-(pid as i32), 0) == 0 }
}

#[cfg(windows)]
fn group_remains(pid: u32) -> bool {
    job::remains(pid)
}

/// Whether anything is left of a service whose first process has ended. A process with the group's id means that the
/// system has given the id to another program: it doesn't as long as any of the group is there.
fn is_left(pid: u32) -> bool {
    group_remains(pid) && !is_running(pid)
}

#[cfg(windows)]
fn terminate_group(pid: u32) {
    job::interrupt(pid);
}

#[cfg(windows)]
fn kill_group(pid: u32) {
    job::kill(pid);
}

/// Whether a process is there and hasn't ended. One that its parent hasn't asked about since it ended is still listed.
#[cfg(target_os = "linux")]
pub fn is_running(pid: u32) -> bool {
    // "12 (a name) S 1 …": the letter is its state.
    std::fs::read(format!("/proc/{pid}/stat")).is_ok_and(|s| !String::from_utf8_lossy(&s).rsplit(") ").next().unwrap_or("").starts_with(['Z', 'X']))
}

#[cfg(all(unix, not(target_os = "linux")))]
pub fn is_running(pid: u32) -> bool {
    // Unlike kill(), this doesn't find those that have ended.
    unsafe { libc::getpgid(pid as i32) != -1 || std::io::Error::last_os_error().raw_os_error() != Some(libc::ESRCH) }
}

#[cfg(windows)]
pub fn is_running(pid: u32) -> bool {
    use std::ffi::c_void;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut c_void;
        fn WaitForSingleObject(handle: *mut c_void, ms: u32) -> u32;
        fn CloseHandle(handle: *mut c_void) -> i32;
    }
    const SYNCHRONIZE: u32 = 0x0010_0000;
    const WAIT_TIMEOUT: u32 = 258;
    const ERROR_ACCESS_DENIED: i32 = 5;
    unsafe {
        let handle = OpenProcess(SYNCHRONIZE, 0, pid);
        if handle.is_null() {
            return std::io::Error::last_os_error().raw_os_error() == Some(ERROR_ACCESS_DENIED);
        }
        let running = WaitForSingleObject(handle, 0) == WAIT_TIMEOUT;
        CloseHandle(handle);
        running
    }
}

/// Writes lines to a service's input, on a thread of its own: a service that doesn't read them keeps that waiting until
/// it has ended.
fn write_lines(mut stdin: ChildStdin) -> Sender<Line> {
    let (tx, rx) = mpsc::channel::<Line>();
    thread::spawn(move || {
        for (text, tell) in rx {
            let _ = tell.send(stdin.write_all(text.as_bytes()));
        }
    });
    tx
}

/// Reads a pipe line by line (lossy UTF-8, CR-only progress lines split too).
fn pipe_lines<R: Read + Send + 'static>(reader: R, id: String, stream: &'static str, tx: Sender<LogLine>) {
    thread::spawn(move || {
        let mut reader = BufReader::with_capacity(64 * 1024, reader);
        let mut buf = Vec::new();
        loop {
            buf.clear();
            match reader.read_until(b'\n', &mut buf) {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    let text = String::from_utf8_lossy(&buf);
                    let text = text.trim_end_matches(['\n', '\r']);
                    // Progress bars redraw with \r; keep only the final frame.
                    let text = text.rsplit('\r').next().unwrap_or(text);
                    if tx.send(LogLine { id: id.clone(), stream, text: text.to_string(), ts: now_ms() }).is_err() {
                        break;
                    }
                }
            }
        }
    });
}

/// Batches log lines so a chatty service cannot flood the IPC bridge.
fn flush_logs<R: Runtime>(app: AppHandle<R>, rx: Receiver<LogLine>) {
    let mut batch: Vec<LogLine> = Vec::with_capacity(512);
    loop {
        match rx.recv_timeout(Duration::from_millis(50)) {
            Ok(line) => {
                batch.push(line);
                // Drain whatever else is ready without blocking.
                while batch.len() < 2000 {
                    match rx.try_recv() {
                        Ok(l) => batch.push(l),
                        Err(_) => break,
                    }
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
        if !batch.is_empty() {
            let _ = app.emit("auxin://logs", &batch);
            batch.clear();
            thread::sleep(Duration::from_millis(30));
        }
    }
}

/// GUI apps on macOS start with a bare PATH. Capture the user's login shell
/// environment once (as editors do) so `npm`, `nvm`, `pyenv` etc. resolve.
pub fn shell_env() -> &'static Vec<(String, String)> {
    static ENV: OnceLock<Vec<(String, String)>> = OnceLock::new();
    ENV.get_or_init(read_shell_env)
}

/// Asks the shell again, which takes as long as opening a terminal does.
pub fn read_shell_env() -> Vec<(String, String)> {
    let base: Vec<(String, String)> = std::env::vars().collect();
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
        const MARK: &str = "__AUXIN_ENV__";
        let mut ask = Command::new(&shell);
        ask.args(["-ilc", &format!("printf '{MARK}'; env -0")]).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
        // An interactive shell takes the terminal the app was started from and keeps it, so Ctrl-C would no longer end the
        // app. Behind `auxin &` it even stops the app, to wait for the terminal. In a session of its own it has none.
        // SAFETY: only a system call, as is needed between fork and exec.
        unsafe {
            ask.pre_exec(|| if libc::setsid() < 0 { Err(std::io::Error::last_os_error()) } else { Ok(()) });
        }
        if let Ok(mut child) = ask.spawn() {
            let (tx, rx) = mpsc::channel();
            let mut out = child.stdout.take().unwrap();
            thread::spawn(move || {
                let mut s = Vec::new();
                let _ = out.read_to_end(&mut s);
                let _ = tx.send(s);
            });
            if let Ok(bytes) = rx.recv_timeout(Duration::from_secs(6)) {
                let _ = child.wait();
                let text = String::from_utf8_lossy(&bytes);
                if let Some((_, env)) = text.split_once(MARK) {
                    let vars: Vec<(String, String)> = env
                        .split('\0')
                        .filter_map(|kv| kv.split_once('='))
                        .filter(|(k, _)| !k.is_empty() && !k.contains('\n'))
                        .map(|(k, v)| (k.to_string(), v.to_string()))
                        .collect();
                    if vars.iter().any(|(k, _)| k == "PATH") {
                        return vars;
                    }
                }
            } else {
                let _ = child.kill();
            }
        }
    }
    base
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::otel::decode_starts;
    use std::collections::BTreeSet;
    use std::sync::{LockResult, Mutex as StdMutex, MutexGuard};
    use tauri::Listener;
    use tauri::test::MockRuntime;

    #[test]
    fn start_streams_output_and_stop_kills_whole_tree() {
        let (_dir, manager, _otel, _port, lines) = with_receiver();
        // A parent that also forks a background child, like `npm run dev` -> node.
        let pid = manager
            .start(StartSpec {
                id: "svc".into(),
                command: "echo hello-from-auxin; echo $AUXIN_TEST_VAR; sleep 30 & sleep 30".into(),
                cwd: std::env::temp_dir().to_string_lossy().into(),
                env: vec![("AUXIN_TEST_VAR".into(), "custom-env-ok".into())],
                ..Default::default()
            })
            .expect("start");
        assert!(
            manager.start(StartSpec { id: "svc".into(), command: "true".into(), cwd: "/".into(), ..Default::default() }).is_err(),
            "double start must fail"
        );

        for line in ["hello-from-auxin", "custom-env-ok"] {
            wait_until(line, || lines.lock().unwrap().contains(&(line.to_string(), "stdout".to_string())));
        }
        assert!(group_remains(pid));

        manager.stop("svc").unwrap();
        let deadline = Instant::now() + Duration::from_secs(4);
        while Instant::now() < deadline && (!manager.running().is_empty() || group_remains(pid)) {
            thread::sleep(Duration::from_millis(50));
        }
        assert!(manager.running().is_empty(), "manager forgot the process");
        assert!(!group_remains(pid), "background child survived stop");
    }

    /// The text and stream of each line that services print.
    #[derive(Debug)]
    struct Lines(AppHandle<MockRuntime>, Arc<StdMutex<Vec<(String, String)>>>);

    impl Lines {
        fn lock(&self) -> LockResult<MutexGuard<'_, Vec<(String, String)>>> {
            // An event that is sent while another one is can be kept back by Tauri until the next one that has a listener.
            // After the last lines there would be none.
            self.0.emit("auxin://logs", [(); 0]).unwrap();
            self.1.lock()
        }
    }

    /// A manager that writes its helpers to a folder with spaces in its name, as macOS has. With a receiver
    /// on a free port, and what its services print.
    fn with_receiver() -> (tempfile::TempDir, Arc<Manager<MockRuntime>>, Arc<OtelState>, u16, Lines) {
        let app = tauri::test::mock_app();
        let dir = tempfile::tempdir().unwrap();
        let mut manager = Manager::new(app.handle().clone());
        manager.helpers = Some(dir.path().join("Application Support/helpers"));
        let manager = Arc::new(manager);
        let (otel, port) = crate::otel::tests::start(&[0]);
        app.manage(manager.clone());
        app.manage(otel.clone());
        let lines = Lines(app.handle().clone(), Arc::default());
        let sink = lines.1.clone();
        app.listen("auxin://logs", move |e| {
            let batch: Vec<serde_json::Value> = serde_json::from_str(e.payload()).unwrap();
            let text = |v: &serde_json::Value| v.as_str().unwrap().to_string();
            sink.lock().unwrap().extend(batch.iter().map(|l| (text(&l["text"]), text(&l["stream"]))));
        });
        (dir, manager, otel, port.unwrap(), lines)
    }

    fn wait_until(what: &str, mut done: impl FnMut() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(10);
        while !done() {
            assert!(Instant::now() < deadline, "no {what}");
            thread::sleep(Duration::from_millis(5));
        }
    }

    #[test]
    fn a_program_that_ends_leaves_no_step_running() {
        let (_dir, manager, otel, _port, lines) = with_receiver();
        const TRACE: &str = "5b8efff798038103d269b633813fc60c";
        // Two services, and one with a watcher in front of it. Their spans all go by the same name.
        let programs =
            [("web", "echo web $$; exec sleep 30"), ("worker", "echo worker $$; exec sleep 30"), ("watched", "sleep 30 & echo watched $!; exec sleep 30")];
        let pids = programs.map(|(id, command)| {
            manager.start(StartSpec { id: id.into(), command: command.into(), cwd: "/".into(), ..Default::default() }).unwrap();
            let pid = || lines.lock().unwrap().iter().find_map(|(text, _)| text.strip_prefix(&format!("{id} "))?.parse::<u32>().ok());
            wait_until("pid", || pid().is_some());
            let pid = pid().unwrap();
            let start = format!(r#"{{"traceId":"{TRACE}","spanId":"{pid:016x}","name":"job","service":"shop","startMs":{},"pid":{pid}}}"#, now_ms());
            otel.insert_new(decode_starts(start.as_bytes(), false).unwrap());
            pid
        });
        let statuses = || pids.map(|pid| otel.spans_for(&[TRACE.into()]).into_iter().find(|s| s.span_id == format!("{pid:016x}")).unwrap().status);
        assert_eq!(statuses(), ["unset"; 3]);

        // The program crashes. The watcher goes on, and doesn't even ask how it ended.
        unsafe { libc::kill(pids[2] as i32, libc::SIGKILL) };
        wait_until("end of the crashed one", || statuses() == ["unset", "unset", "error"]);
        assert_eq!(manager.running().len(), 3);
        manager.stop("worker").unwrap();
        wait_until("end of the stopped one", || statuses() == ["unset", "error", "error"]);
        manager.stop("web").unwrap();
        manager.stop("watched").unwrap();
        wait_until("stop", || manager.running().is_empty());
    }

    #[test]
    fn node_options_are_added_to_not_replaced() {
        let plain = Path::new("/data/auxin-live.cjs");
        assert_eq!(node_options("", plain), "--require=/data/auxin-live.cjs");
        // First, and in this form: where Next.js keeps one of two, it's the service's own.
        assert_eq!(node_options("--max-old-space-size=4096 -r ./a.js", plain), "--require=/data/auxin-live.cjs --max-old-space-size=4096 -r ./a.js");
        assert_eq!(node_options("", Path::new(r#"/a "b" c/x.cjs"#)), r#"--require="/a \"b\" c/x.cjs""#);
        assert_eq!(node_options("", Path::new(r"C:\Some One\x.cjs")), r#"--require="C:\\Some One\\x.cjs""#);
        assert_eq!(node_options("", Path::new(r"C:\Users\x.cjs")), r"--require=C:\Users\x.cjs");
    }

    #[test]
    fn a_python_path_keeps_what_was_on_it() {
        let folder = Path::new("/Application Support/python");
        assert_eq!(with_first(folder, ""), "/Application Support/python");
        // An empty part is the current folder, so none may be added or lost.
        assert_eq!(with_first(folder, "src:../lib:"), "/Application Support/python:src:../lib:");
    }

    #[test]
    fn a_service_gets_the_start_helper_only_when_asked() {
        let (dir, manager, otel, port, lines) = with_receiver();
        let helpers = dir.path().join("Application Support/helpers");
        let (file, python) = (helpers.join("node/auxin-live.cjs"), helpers.join("python"));
        let spec = |id: &str, own: &[&str], live_helper| StartSpec {
            id: id.into(),
            command: format!("echo \"{id}: $NODE_OPTIONS|$PYTHONPATH|$AUXIN_LIVE_PORTS\""),
            cwd: "/".into(),
            env: own.iter().flat_map(|v| [(" NODE_OPTIONS".to_string(), v.to_string()), ("PYTHONPATH ".to_string(), format!("/{v}"))]).collect(),
            live_helper,
            ..Default::default()
        };
        let said = |id: &str| {
            let find = || {
                lines.lock().unwrap().iter().find_map(|(text, stream)| text.strip_prefix(&format!("{id}: ")).filter(|_| stream == "stdout").map(String::from))
            };
            wait_until(id, || find().is_some());
            find().unwrap()
        };

        manager.start(spec("off", &["--no-warnings"], false)).unwrap();
        assert_eq!(said("off"), "--no-warnings|/--no-warnings|");
        assert!(!helpers.exists());

        // The last value given is the one the service would have got.
        manager.start(spec("on", &["--old", "--no-warnings"], true)).unwrap();
        assert_eq!(said("on"), format!("--require=\"{}\" --no-warnings|{}:/--no-warnings|{port}", file.display(), python.display()));
        assert_eq!(std::fs::read_to_string(&file).unwrap(), NODE_HELPER);
        // The name that Python looks for.
        assert_eq!(std::fs::read_to_string(python.join("sitecustomize.py")).unwrap(), PYTHON_HELPER);

        // Without a value of its own, it keeps the one from the shell. Spans can also come through a pass-through.
        let proxies = Proxies::default();
        let proxy = tauri::async_runtime::block_on(async { proxies.port_for("http://127.0.0.1:9", &otel) }).unwrap();
        manager.app.manage(proxies);
        std::fs::write(&file, "an older version").unwrap();
        manager.start(spec("shell", &[], true)).unwrap();
        let shell = |name: &str| shell_env().iter().find(|(k, _)| k == name).map_or("", |(_, v)| v);
        assert_eq!(said("shell"), format!("{}|{}|{port},{proxy}", node_options(shell("NODE_OPTIONS"), &file), with_first(&python, shell("PYTHONPATH"))));
        assert_eq!(std::fs::read_to_string(&file).unwrap(), NODE_HELPER);
    }

    #[test]
    fn a_service_keeps_what_its_env_file_sets() {
        let (dir, manager, _otel, _port, lines) = with_receiver();
        let file = dir.path().join(".env");
        std::fs::write(&file, "PYTHONPATH=src\nNODE_OPTIONS=--no-warnings\n").unwrap();
        // Like the loaders of these files, it takes the file's value only where there is none yet.
        let start = |id: &str, own: &[(&str, &str)]| {
            manager
                .start(StartSpec {
                    id: id.into(),
                    command: format!("echo \"{id}: ${{NODE_OPTIONS-from the file}}|${{PYTHONPATH-from the file}}\""),
                    cwd: dir.path().to_string_lossy().into(),
                    env: own.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(),
                    live_helper: true,
                    ..Default::default()
                })
                .unwrap();
            let find = || lines.lock().unwrap().iter().find_map(|(text, _)| text.strip_prefix(&format!("{id}: ")).map(String::from));
            wait_until(id, || find().is_some());
            let said = find().unwrap();
            let (node, python) = said.split_once('|').unwrap();
            [node, python].map(|v| v.contains("Application Support/helpers"))
        };
        // Loaders leave a value from the shell alone too.
        let shell = ["NODE_OPTIONS", "PYTHONPATH"].map(|name| shell_env().iter().any(|(k, _)| k == name));
        assert_eq!(start("none", &[]), shell);
        let note = format!(
            "{} sets PYTHONPATH, so its Python steps won't show while they run. To see them, set PYTHONPATH under Environment variables in Auxin too.",
            file.display()
        );
        assert_eq!(lines.lock().unwrap().contains(&(note, "system".to_string())), !shell[1]);
        // With a value of its own in Auxin, the file's never counted.
        assert_eq!(start("node", &[("NODE_OPTIONS", "")]), [true, shell[1]]);
        assert_eq!(start("python", &[("PYTHONPATH", "lib")]), [shell[0], true]);
    }

    #[test]
    fn a_service_behind_a_proxy_reaches_auxin_directly() {
        let (dir, manager, _otel, port, lines) = with_receiver();
        std::fs::write(dir.path().join(".env"), "NO_PROXY=file.corp\n").unwrap();
        let start = |id: &str, own: &[(&str, &str)]| {
            let endpoint = ("OTEL_EXPORTER_OTLP_ENDPOINT", format!("http://127.0.0.1:{port}"));
            let env = own.iter().map(|(k, v)| (k.to_string(), v.to_string())).chain([(endpoint.0.into(), endpoint.1)]).collect();
            let command = format!("echo \"{id}: $NO_PROXY|$no_proxy\"");
            manager.start(StartSpec { id: id.into(), command, cwd: dir.path().to_string_lossy().into(), env, ..Default::default() }).unwrap();
            let find = || lines.lock().unwrap().iter().find_map(|(text, _)| text.strip_prefix(&format!("{id}: ")).map(String::from));
            wait_until(id, || find().is_some());
            find().unwrap()
        };
        let proxy = ("HTTP_PROXY ", "http://127.0.0.1:9");
        // The last of two is the one the service would have got.
        assert_eq!(start("own", &[proxy, ("NO_PROXY", "old"), (" NO_PROXY", "a"), ("no_proxy", "b")]), "a,127.0.0.1|b,127.0.0.1");
        // Where one is set already, the loader of the file leaves it alone.
        let shell = shell_env().iter().find(|(k, _)| k == "NO_PROXY").map_or("file.corp", |(_, v)| v);
        let said = start("file", &[proxy]);
        assert!(said.starts_with(shell) && said.split('|').all(|hosts| hosts.ends_with("127.0.0.1")), "{said}");
    }

    #[test]
    fn services_that_start_together_all_get_the_helper() {
        let (dir, manager, _otel, port, lines) = with_receiver();
        let helpers = ["node/auxin-live.cjs", "python/sitecustomize.py"].map(|f| dir.path().join("Application Support/helpers").join(f));
        for round in 0..5 {
            for file in &helpers {
                std::fs::create_dir_all(file.parent().unwrap()).unwrap();
                std::fs::write(file, "an older version").unwrap();
            }
            let ids = [0, 1, 2, 3, 4, 5].map(|i| format!("{round}-{i}"));
            let together = std::sync::Barrier::new(ids.len());
            thread::scope(|s| {
                for id in &ids {
                    let command = format!("echo \"{id}: $AUXIN_LIVE_PORTS\"");
                    let spec = StartSpec { id: id.clone(), command, cwd: "/".into(), live_helper: true, ..Default::default() };
                    let (manager, together) = (&manager, &together);
                    s.spawn(move || {
                        together.wait();
                        manager.start(spec).unwrap();
                    });
                }
            });
            for id in &ids {
                let said = || lines.lock().unwrap().iter().find_map(|(text, _)| text.strip_prefix(&format!("{id}: ")).map(String::from));
                wait_until(id, || said().is_some());
                assert_eq!(said().unwrap(), port.to_string(), "{id}: {:?}", lines.lock().unwrap());
            }
            assert_eq!(helpers.each_ref().map(|f| std::fs::read_to_string(f).unwrap()), [NODE_HELPER, PYTHON_HELPER]);
        }
    }

    fn named_pipe(path: &Path) {
        let path = std::ffi::CString::new(path.to_str().unwrap()).unwrap();
        assert_eq!(unsafe { libc::mkfifo(path.as_ptr(), 0o600) }, 0);
    }

    /// Starts a service with the helper on another thread. Returns what gets the outcome.
    fn start_with_helper(manager: &Arc<Manager<MockRuntime>>, id: &str, cwd: &Path) -> Receiver<Result<u32, String>> {
        let (tell, told) = mpsc::channel();
        let (manager, spec) = (
            manager.clone(),
            StartSpec { id: id.into(), command: "sleep 30".into(), cwd: cwd.to_string_lossy().into(), live_helper: true, ..Default::default() },
        );
        thread::spawn(move || tell.send(manager.start(spec)));
        told
    }

    #[test]
    fn an_env_file_that_is_a_named_pipe_keeps_no_service_from_starting() {
        // Tools that keep secrets off the disk provide it like that. Reading it waits until they write.
        let (dir, manager, ..) = with_receiver();
        named_pipe(&dir.path().join(".env"));
        let told = start_with_helper(&manager, "api", dir.path());
        assert!(told.recv_timeout(Duration::from_secs(5)).expect("it starts").is_ok());
        manager.shutdown_all();
    }

    #[test]
    fn a_start_that_waits_for_a_file_keeps_nothing_else_waiting() {
        let (dir, manager, ..) = with_receiver();
        let helper = dir.path().join("Application Support/helpers/node/auxin-live.cjs");
        std::fs::create_dir_all(helper.parent().unwrap()).unwrap();
        named_pipe(&helper);
        let started = start_with_helper(&manager, "slow", dir.path());
        thread::sleep(Duration::from_millis(200));
        let (tell, told) = mpsc::channel();
        let other = manager.clone();
        thread::spawn(move || tell.send(other.running()));
        let running = told.recv_timeout(Duration::from_secs(5));
        // Lets the read end.
        std::fs::write(&helper, "an older version").unwrap();
        assert_eq!(running.expect("an answer"), []);
        started.recv_timeout(Duration::from_secs(5)).unwrap().unwrap();
        manager.shutdown_all();
        // One that is only ready now would be left running.
        assert!(manager.start(StartSpec { id: "late".into(), command: "sleep 30".into(), cwd: "/".into(), ..Default::default() }).is_err());
    }

    #[test]
    fn the_window_asks_for_the_helper_by_this_name() {
        let spec = |more: &str| serde_json::from_str::<StartSpec>(&format!(r#"{{"id":"a","command":"b","cwd":"/","env":[],"venv":null{more}}}"#)).unwrap();
        assert!(spec(r#","liveHelper":true"#).live_helper);
        assert!(!spec("").live_helper);
    }

    #[test]
    fn a_service_starts_without_the_helper_when_it_cant_be_written() {
        let (dir, manager, _otel, _port, lines) = with_receiver();
        std::fs::write(dir.path().join("Application Support"), "a file where the folder should be").unwrap();
        manager
            .start(StartSpec { id: "job".into(), command: "echo \"up:$AUXIN_LIVE_PORTS\"".into(), cwd: "/".into(), live_helper: true, ..Default::default() })
            .unwrap();
        wait_until("output", || lines.lock().unwrap().iter().any(|(text, _)| text == "up:"));
        assert!(lines.lock().unwrap().iter().any(|(text, stream)| stream == "system" && text.starts_with("Its steps won't show while they run this time: ")));
    }

    const REGISTER: &str = "--require @opentelemetry/auto-instrumentations-node/register";
    const JOB: &str = "4bf92f3577b34da6a3ce929d0e0e4736";

    /// Starts a service that sends its spans to this receiver, and gives the address it listens on.
    fn start_traced(manager: &Manager<MockRuntime>, port: u16, lines: &Lines, spec: StartSpec) -> String {
        let receiver = format!("http://127.0.0.1:{port}");
        let env = [
            ("OTEL_EXPORTER_OTLP_ENDPOINT", receiver.as_str()),
            ("OTEL_EXPORTER_OTLP_PROTOCOL", "http/protobuf"),
            ("OTEL_SERVICE_NAME", &spec.id),
            ("OTEL_BSP_SCHEDULE_DELAY", "200"),
            ("OTEL_METRICS_EXPORTER", "none"),
            ("OTEL_LOGS_EXPORTER", "none"),
        ];
        let env = env.map(|(k, v)| (k.to_string(), v.to_string())).into_iter().chain(spec.env.clone()).collect();
        manager.start(StartSpec { env, ..spec }).unwrap();
        let address = || {
            let lines = lines.lock().unwrap();
            let after = |text: &str| ["ready ", "running on http://"].iter().find_map(|start| Some(text.split_once(start)?.1.split(' ').next()?.to_string()));
            lines.iter().find_map(|(text, _)| after(text))
        };
        wait_until("server", || address().is_some_and(|a| std::net::TcpStream::connect(a).is_ok()));
        address().unwrap()
    }

    /// Asks for the job of 1.5 s, in the trace `JOB`, and gives the status of the answer.
    fn ask_for_job(address: &str) -> u16 {
        let (url, header) = (format!("http://{address}/job"), format!("00-{JOB}-00f067aa0ba902b7-01"));
        tauri::async_runtime::block_on(async { reqwest::Client::new().get(url).header("traceparent", header).send().await.unwrap().status().as_u16() })
    }

    /// Starts a service with the helper, asks it for its job, and checks that the job shows while it runs. The
    /// request makes these spans and no others.
    fn job_shows_while_it_runs(spec: StartSpec, spans: &[&str]) {
        let (_dir, manager, otel, port, lines) = with_receiver();
        let name = spec.id.clone();
        let address = start_traced(&manager, port, &lines, StartSpec { live_helper: true, ..spec });

        let trace = [JOB.to_string()];
        let before = otel.status().spans;
        let sent = Instant::now();
        let answer = thread::spawn(move || ask_for_job(&address));
        let job = || otel.spans_for(&trace).into_iter().find(|s| s.name == "resize video");
        wait_until("open span", || job().is_some());
        let seen = sent.elapsed();
        let open = job().unwrap();
        assert!(open.in_progress && seen < Duration::from_millis(500), "{name}: seen after {seen:?}");
        assert_eq!((open.service.as_str(), open.kind, open.duration_ms), (name.as_str(), "consumer", 0.0));
        let text = |key: &str| open.attributes.iter().find(|(k, _)| k == key).map(|(_, v)| v.as_str());
        assert_eq!((text("messaging.destination.name"), text("app.password")), (Some("videos"), Some(crate::topology::MASK)));

        assert_eq!(answer.join().unwrap(), 200);
        wait_until("end", || job().is_some_and(|s| !s.in_progress));
        let done = job().unwrap();
        assert!(done.duration_ms >= 1490.0);
        assert_eq!((done.span_id, done.parent_span_id, done.start_ms), (open.span_id, open.parent_span_id, open.start_ms));
        // Longer than the SDK holds spans: the helper's own requests would have shown up by now.
        thread::sleep(Duration::from_millis(500));
        let all = otel.spans_for(&trace);
        assert_eq!(all.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(), spans);
        assert_eq!(otel.status().spans - before, spans.len());
        assert!(all.iter().all(|s| !s.in_progress));
        // uvicorn's log goes there.
        assert!(!lines.lock().unwrap().iter().any(|(text, stream)| stream == "stderr" && !text.starts_with("INFO: ")), "{lines:?}");
        manager.stop(&name).unwrap();
        wait_until("stop", || manager.running().is_empty());
    }

    fn fixture(name: &str) -> String {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures").join(name).to_string_lossy().into()
    }

    /// Needs Node and `npm ci` in fixtures/otel.
    #[test]
    #[ignore]
    fn real_node_sdk_says_when_a_job_begins() {
        // An ES module, with the hook the SDK needs for those, and a CommonJS one whose own NODE_OPTIONS load
        // the SDK before the helper.
        let esm = format!("node --no-warnings --experimental-loader=@opentelemetry/instrumentation/hook.mjs {REGISTER} job.mjs");
        for (name, command, own) in [("esm", esm, ""), ("cjs", "node job.js".into(), REGISTER)] {
            // The other detectors ask the network whether this is a cloud machine, and spans wait for the answer.
            let env = [("OTEL_NODE_RESOURCE_DETECTORS", "env"), ("NODE_OPTIONS", own)].map(|(k, v)| (k.to_string(), v.to_string())).to_vec();
            job_shows_while_it_runs(StartSpec { id: name.into(), command, cwd: fixture("otel"), env, ..Default::default() }, &["GET", "resize video"]);
        }
    }

    /// Needs Node and `npm ci` in fixtures/otel. The SDK's `register` file sends the last spans on SIGTERM but keeps the
    /// service running, so both files end with the line that Auxin shows for that (src/flows/gaps.ts).
    #[test]
    #[ignore]
    fn real_node_sdk_sends_its_last_spans_on_stop() {
        let esm = format!("node --no-warnings --experimental-loader=@opentelemetry/instrumentation/hook.mjs {REGISTER} job.mjs");
        for (name, command) in [("esm", esm), ("cjs", format!("node {REGISTER} job.js"))] {
            let (_dir, manager, otel, port, lines) = with_receiver();
            // Without the stop, they would be sent after a minute.
            let env = [("OTEL_NODE_RESOURCE_DETECTORS", "env"), ("OTEL_BSP_SCHEDULE_DELAY", "60000")].map(|(k, v)| (k.to_string(), v.to_string())).to_vec();
            let address = start_traced(&manager, port, &lines, StartSpec { id: name.into(), command, cwd: fixture("otel"), env, ..Default::default() });
            assert_eq!(ask_for_job(&address), 200);
            let names = || otel.spans_for(&[JOB.to_string()]).into_iter().map(|s| s.name).collect::<BTreeSet<_>>();
            assert!(names().is_empty());

            let asked = Instant::now();
            manager.stop(name).unwrap();
            wait_until("stop", || manager.running().is_empty());
            let took = asked.elapsed();
            assert_eq!(names(), BTreeSet::from(["GET", "resize video"].map(String::from)), "{name}");
            // It wasn't killed, which happens after 5 s.
            assert!(took < Duration::from_secs(3), "{name}: stopped after {took:?}");
        }
    }

    /// Needs the virtualenv that fixtures/otel-python/requirements.txt describes.
    #[test]
    #[ignore]
    fn real_python_sdk_says_when_a_job_begins() {
        let cwd = fixture("otel-python");
        // `--reload` runs the service in a process of its own, and opentelemetry-instrument has its own sitecustomize.
        for (name, command) in [
            ("plain", "python job.py"),
            ("reload", "uvicorn job:app --port 0 --reload"),
            ("instrumented", "opentelemetry-instrument python job.py"),
            ("both", "opentelemetry-instrument uvicorn job:app --port 0 --reload"),
        ] {
            let venv = Some(format!("{cwd}/.venv"));
            job_shows_while_it_runs(StartSpec { id: name.into(), command: command.into(), cwd: cwd.clone(), venv, ..Default::default() }, &["resize video"]);
        }
    }

    #[test]
    fn shutdown_all_leaves_no_orphans() {
        let app = tauri::test::mock_app();
        let manager = Arc::new(Manager::new(app.handle().clone()));
        app.manage(manager.clone());
        let mut pids = vec![];
        for i in 0..3 {
            pids.push(manager.start(StartSpec { id: format!("s{i}"), command: "sleep 30 & sleep 30".into(), cwd: "/".into(), ..Default::default() }).unwrap());
        }
        thread::sleep(Duration::from_millis(300));
        manager.shutdown_all();
        thread::sleep(Duration::from_millis(300));
        for pid in pids {
            assert!(!group_remains(pid), "group {pid} still alive after shutdown");
        }
    }

    #[test]
    fn a_service_is_told_to_stop_only_once() {
        let app = tauri::test::mock_app();
        let manager = Arc::new(Manager::new(app.handle().clone()));
        app.manage(manager.clone());
        let folder = tempfile::tempdir().unwrap();
        let said = || std::fs::read_to_string(folder.path().join("log")).unwrap_or_default();
        let command = r#"exec sh -c 'sleep 30 & trap "echo told >> log; sleep 1 && echo cleaned up >> log; exit" TERM; echo ready > log; wait'"#;
        manager.start(StartSpec { id: "s".into(), command: command.into(), cwd: folder.path().to_string_lossy().into(), ..Default::default() }).unwrap();
        wait_until("start", || said() == "ready\n");
        // Stop, Restart or `auxin down` while it cleans up, then Quit, and a signal while that goes on.
        manager.stop("s").unwrap();
        thread::sleep(Duration::from_millis(200));
        manager.stop("s").unwrap();
        thread::sleep(Duration::from_millis(200));
        thread::scope(|s| {
            s.spawn(|| manager.shutdown_all());
            s.spawn(|| manager.shutdown_all());
        });
        assert_eq!(said(), "ready\ntold\ncleaned up\n");
    }

    /// Sends a service a line on another thread. Returns what gets the outcome.
    fn send(manager: &Arc<Manager<MockRuntime>>, id: &str, text: &str) -> Receiver<Result<(), String>> {
        let (tell, told) = mpsc::channel();
        let (manager, id, text) = (manager.clone(), id.to_string(), text.to_string());
        thread::spawn(move || tell.send(tauri::async_runtime::block_on(manager.send_input(&id, &text))));
        // So that it is on its way before the next one.
        thread::sleep(Duration::from_millis(50));
        told
    }

    /// More than a pipe holds.
    const LONG: usize = 200_000;

    #[test]
    fn lines_reach_a_service_in_the_order_they_were_sent() {
        let (_dir, manager, _otel, _port, lines) = with_receiver();
        assert_eq!(send(&manager, "s", "hello").recv().unwrap(), Err("not running".into()));
        // The first line waits until it reads, and the others behind that.
        manager.start(StartSpec { id: "s".into(), command: "sleep 1; exec cat".into(), cwd: "/".into(), ..Default::default() }).unwrap();
        let texts: Vec<String> = [".".repeat(LONG)].into_iter().chain((1..=8).map(|n| n.to_string())).collect();
        let sent: Vec<_> = texts.iter().map(|text| send(&manager, "s", text)).collect();
        assert!(sent.iter().all(|told| told.try_recv().is_err()));
        for told in sent {
            assert_eq!(told.recv_timeout(Duration::from_secs(5)).unwrap(), Ok(()));
        }
        let said = || lines.lock().unwrap().iter().filter(|(_, stream)| stream == "stdout").map(|(text, _)| text.clone()).collect::<Vec<_>>();
        wait_until("last line", || said().len() == texts.len());
        assert!(said() == texts, "{:?}", &said()[1..]);
        manager.shutdown_all();
    }

    #[test]
    fn a_service_that_does_not_read_its_input_keeps_nothing_waiting() {
        let (_dir, manager, ..) = with_receiver();
        let start = |id: &str| manager.start(StartSpec { id: id.into(), command: "exec sleep 8".into(), cwd: "/".into(), ..Default::default() }).unwrap();
        start("stop");
        start("quit");
        let (stopped, quit) = (send(&manager, "stop", &".".repeat(LONG)), send(&manager, "quit", &".".repeat(LONG)));
        assert!(stopped.try_recv().is_err() && quit.try_recv().is_err());

        let began = Instant::now();
        assert_eq!(manager.running().len(), 2);
        start("other");
        manager.stop("stop").unwrap();
        // Its end is that of the write as well.
        assert!(stopped.recv_timeout(Duration::from_secs(3)).expect("an answer").is_err());
        wait_until("stop", || manager.running().iter().all(|(id, _)| id != "stop"));
        manager.shutdown_all();
        assert!(quit.recv_timeout(Duration::from_secs(1)).expect("an answer").is_err());
        assert!(began.elapsed() < Duration::from_secs(4), "{:?}", began.elapsed());
    }

    /// A shell that starts more than one program stays there, and so does /bin/sh on Debian and Ubuntu for just one.
    /// It ends as soon as it is told to, before what it started has.
    #[test]
    fn a_service_has_stopped_once_all_it_started_has() {
        let app = tauri::test::mock_app();
        let manager = Arc::new(Manager::new(app.handle().clone()));
        app.manage(manager.clone());
        let folder = tempfile::tempdir().unwrap();
        let start = |id: &str, on_stop: &str| {
            let log = folder.path().join(id);
            let command = format!(r#"sh -c 'sleep 30 & trap "{on_stop}" TERM; echo ready >> {id}; wait; wait'; true"#);
            let pid = manager.start(StartSpec { id: id.into(), command, cwd: folder.path().to_string_lossy().into(), ..Default::default() }).unwrap();
            wait_until("start", || std::fs::read_to_string(&log).is_ok_and(|said| said == "ready\n"));
            (pid, log)
        };

        let (_, tidy) = start("tidy", "sleep 1; echo cleaned up >> tidy; exit");
        let (stuck, _) = start("stuck", "sleep 30");
        manager.stop("tidy").unwrap();
        manager.stop("stuck").unwrap();
        wait_until("stop", || manager.running().iter().all(|(id, _)| id != "tidy"));
        assert_eq!(std::fs::read_to_string(tidy).unwrap(), "ready\ncleaned up\n");
        assert!(manager.running().iter().any(|(id, _)| id == "stuck"));
        wait_until("being killed", || manager.running().is_empty());
        assert!(!group_remains(stuck));

        let (_, on_quit) = start("quit", "sleep 1; echo cleaned up >> quit; exit");
        manager.shutdown_all();
        assert_eq!(std::fs::read_to_string(on_quit).unwrap(), "ready\ncleaned up\n");
    }

    #[test]
    fn quitting_ends_what_finished_services_left_running() {
        let app = tauri::test::mock_app();
        let manager = Arc::new(Manager::new(app.handle().clone()));
        app.manage(manager.clone());
        let folder = tempfile::tempdir().unwrap();
        let said = |log: &str| std::fs::read_to_string(folder.path().join(log)).unwrap_or_default();
        // One of two programs fails, and with it the shell. The other goes on.
        let start = |log: &str, other: &str| {
            let command = format!("sh -c '{other}' & until [ -s {log} ]; do sleep 0.05; done; exit 1");
            let pid = manager.start(StartSpec { id: "s".into(), command, cwd: folder.path().to_string_lossy().into(), ..Default::default() }).unwrap();
            wait_until("end", || manager.running().is_empty());
            pid
        };
        let tidy = |log: &str| format!(r#"sleep 30 & trap "echo told >> {log}; sleep 1; echo cleaned up >> {log}; exit" TERM; echo ready >> {log}; wait"#);
        // What this one starts ignores it as well.
        let deaf = r#"trap "" TERM; echo ready >> deaf; sleep 30; true"#;
        let left = [start("first", &tidy("first")), start("second", &tidy("second")), start("deaf", deaf)];

        // They have finished as far as Auxin goes, and it lets them be.
        assert_eq!(manager.stop("s"), Err("not running".into()));
        thread::sleep(Duration::from_millis(1500));
        assert!(left.iter().all(|&pid| group_remains(pid)));
        assert_eq!([said("first"), said("second")], ["ready\n"; 2]);

        // A signal, and Quit while that goes on.
        thread::scope(|s| {
            s.spawn(|| manager.shutdown_all());
            thread::sleep(Duration::from_millis(200));
            s.spawn(|| manager.shutdown_all());
        });
        assert_eq!([said("first"), said("second")], ["ready\ntold\ncleaned up\n"; 2]);
        wait_until("end of all", || !left.iter().any(|&pid| group_remains(pid)));
    }

    #[test]
    fn quitting_leaves_other_programs_alone() {
        use std::os::unix::process::CommandExt;
        let app = tauri::test::mock_app();
        let manager = Arc::new(Manager::new(app.handle().clone()));
        app.manage(manager.clone());
        // What it leaves running goes on until its input has ended, which is when the service has.
        let command = "exec 3<&0; (cat; sleep 1) <&3 & exit".into();
        let pid = manager.start(StartSpec { id: "s".into(), command, cwd: "/".into(), ..Default::default() }).unwrap();
        wait_until("end", || manager.running().is_empty());
        assert!(group_remains(pid) && manager.left.lock().unwrap().len() == 1);
        // Once a group has ended, the system can give its id to another.
        wait_until("end of what was left", || !group_remains(pid));
        let ended = Instant::now();
        wait_until("its id to be forgotten", || manager.left.lock().unwrap().is_empty());
        assert!(ended.elapsed() < Duration::from_secs(3));

        // Even if that comes before Auxin has looked again.
        let mut other = Command::new("sleep").arg("30").process_group(0).spawn().unwrap();
        manager.left.lock().unwrap().push(Running { pid: other.id(), input: None, stop_requested: Arc::default() });
        manager.shutdown_all();
        thread::sleep(Duration::from_millis(100));
        assert!(other.try_wait().unwrap().is_none());
        other.kill().unwrap();
        other.wait().unwrap();
    }

    /// Not a test of its own, but the app that the one below starts in a terminal.
    #[test]
    #[ignore = "the test below starts it"]
    fn app_in_a_terminal() {
        if std::env::var_os("AUXIN_TEST_TERMINAL").is_some() {
            read_shell_env();
            // SAFETY: system calls without pointers.
            let still_ours = unsafe { libc::tcgetpgrp(0) == libc::getpgrp() };
            std::process::exit(if still_ours { 7 } else { 1 });
        }
    }

    #[test]
    fn asking_the_shell_leaves_the_terminal_to_the_app() {
        use std::fs::File;
        use std::os::fd::FromRawFd;
        use std::os::unix::process::CommandExt;
        use std::ptr::null_mut;
        let (mut screen, mut terminal) = (-1, -1);
        // SAFETY: it fills in the two descriptors, which the files then own.
        let (_screen, terminal) = unsafe {
            assert_eq!(libc::openpty(&mut screen, &mut terminal, null_mut(), null_mut(), null_mut()), 0);
            (File::from_raw_fd(screen), File::from_raw_fd(terminal))
        };
        let mut app = Command::new(std::env::current_exe().unwrap());
        app.args(["--exact", "process::tests::app_in_a_terminal", "--ignored"]).env("AUXIN_TEST_TERMINAL", "1").env("SHELL", "/bin/bash");
        // SAFETY: only system calls, as is needed between fork and exec.
        unsafe {
            app.pre_exec(|| if libc::setsid() < 0 || libc::ioctl(0, libc::TIOCSCTTY as _, 0) < 0 { Err(std::io::Error::last_os_error()) } else { Ok(()) });
        }
        // Ctrl-C has to reach it there.
        assert_eq!(app.stdin(terminal).stdout(Stdio::null()).status().unwrap().code(), Some(7));
    }

    #[test]
    fn bad_folder_is_reported() {
        let app = tauri::test::mock_app();
        let manager = Manager::new(app.handle().clone());
        let err = manager.start(StartSpec { id: "x".into(), command: "true".into(), cwd: "/definitely/not/here".into(), ..Default::default() }).unwrap_err();
        assert!(err.contains("folder not found"));
    }
}

/// With `cmd` and its programs, what `tests` checks with a shell.
#[cfg(all(test, windows))]
mod on_windows {
    use super::*;
    use tauri::Listener;
    use tauri::test::MockRuntime;

    struct Auxin {
        dir: tempfile::TempDir,
        manager: Arc<Manager<MockRuntime>>,
        /// What the services print, and Auxin about them.
        lines: Arc<Mutex<Vec<String>>>,
    }

    impl Auxin {
        fn open() -> Auxin {
            let app = tauri::test::mock_app();
            let manager = Arc::new(Manager::new(app.handle().clone()));
            app.manage(manager.clone());
            let lines = Arc::<Mutex<Vec<String>>>::default();
            let sink = lines.clone();
            app.listen("auxin://logs", move |e| {
                let batch: Vec<serde_json::Value> = serde_json::from_str(e.payload()).unwrap();
                sink.lock().unwrap().extend(batch.iter().map(|line| line["text"].as_str().unwrap().to_string()));
            });
            Auxin { dir: tempfile::tempdir().unwrap(), manager, lines }
        }

        fn write(&self, file: &str, text: &str) {
            let file = self.dir.path().join(file);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, text).unwrap();
        }

        /// Starts a service with this command in the temporary folder.
        fn start(&self, command: &str, spec: StartSpec) -> u32 {
            let cwd = self.dir.path().to_string_lossy().into();
            self.manager.start(StartSpec { id: "s".into(), command: command.into(), cwd, ..spec }).unwrap()
        }

        /// The first line that starts like this, without that.
        fn line(&self, start: &str) -> String {
            // One that Tauri keeps back comes with the next event, as `tests::Lines` says.
            let next = || self.manager.app.emit("auxin://logs", [(); 0]).unwrap();
            let found = || self.lines.lock().unwrap().iter().find_map(|line| line.strip_prefix(start).map(String::from));
            wait_until(start, || {
                next();
                found().is_some()
            });
            found().unwrap()
        }
    }

    impl Drop for Auxin {
        /// A test that fails shows the log, which says whether the service has ended and how.
        fn drop(&mut self) {
            if thread::panicking() {
                println!("the log: {:#?}", self.lines.lock());
            }
        }
    }

    fn wait_until(what: &str, mut done: impl FnMut() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(30);
        while !done() {
            assert!(Instant::now() < deadline, "no {what}");
            thread::sleep(Duration::from_millis(20));
        }
    }

    #[test]
    fn a_command_runs_as_it_was_typed() {
        let auxin = Auxin::open();
        auxin.write(r"My Tools\say.cmd", "@echo said %1 and %2\r\n");
        auxin.start(r#""My Tools\say.cmd" "x  y" z&& exit 3"#, StartSpec::default());
        assert_eq!(auxin.line("said "), r#""x  y" and z"#);
        auxin.line("Process exited with code 3");
    }

    #[test]
    fn a_wrapper_of_the_project_runs() {
        let auxin = Auxin::open();
        // For other systems' shells, and for cmd.
        auxin.write("gradlew", "#!/bin/sh\n");
        auxin.write("gradlew.bat", "@echo task %1\r\n");
        auxin.start(r".\gradlew bootRun", StartSpec::default());
        assert_eq!(auxin.line("task "), "bootRun");
    }

    /// Not a test by itself, but the service of those below, by starting this very program again. It does with a
    /// Ctrl-C what its first word says.
    #[test]
    fn service() {
        let Ok(kind) = std::env::var("AUXIN_TEST_SERVICE") else { return };
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn SetConsoleCtrlHandler(handler: Option<extern "system" fn(u32) -> i32>, add: i32) -> i32;
        }
        extern "system" fn tidy(_: u32) -> i32 {
            println!("cleaning up");
            thread::sleep(Duration::from_millis(500));
            println!("cleaned up");
            std::process::exit(0)
        }
        extern "system" fn deaf(_: u32) -> i32 {
            println!("ignored");
            1
        }
        // SAFETY: the handler is a plain function that is always there.
        unsafe { SetConsoleCtrlHandler(Some(if kind == "tidy" { tidy } else { deaf }), 1) };
        println!("{kind} {}", std::process::id());
        thread::sleep(Duration::from_secs(60));
    }

    impl Auxin {
        /// Starts such a service, and gives its own process id: Auxin only knows that of the cmd before it.
        fn start_service(&self, kind: &str) -> u32 {
            let command = format!("\"{}\" --exact process::on_windows::service --nocapture", std::env::current_exe().unwrap().display());
            self.start(&command, StartSpec { env: vec![("AUXIN_TEST_SERVICE".into(), kind.into())], ..Default::default() });
            self.line(&format!("{kind} ")).parse().unwrap()
        }
    }

    #[test]
    fn a_service_can_clean_up_when_it_is_stopped() {
        let auxin = Auxin::open();
        let pid = auxin.start_service("tidy");
        auxin.manager.stop("s").unwrap();
        auxin.line("cleaned up");
        wait_until("end", || !is_running(pid) && auxin.manager.running().is_empty());
        auxin.line("Stopped");
    }

    #[test]
    fn a_service_that_does_not_stop_is_killed() {
        let auxin = Auxin::open();
        let pid = auxin.start_service("deaf");
        auxin.manager.stop("s").unwrap();
        auxin.line("ignored");
        assert!(is_running(pid));
        wait_until("end", || !is_running(pid) && auxin.manager.running().is_empty());
    }

    #[test]
    fn a_service_that_does_not_read_its_input_can_clean_up_too() {
        let auxin = Auxin::open();
        let pid = auxin.start_service("tidy");
        let (tell, told) = mpsc::channel();
        let manager = auxin.manager.clone();
        // More than a pipe holds.
        thread::spawn(move || tell.send(tauri::async_runtime::block_on(manager.send_input("s", &".".repeat(200_000)))));
        assert!(told.recv_timeout(Duration::from_millis(500)).is_err(), "it was read");
        let began = Instant::now();
        auxin.manager.stop("s").unwrap();
        assert!(began.elapsed() < Duration::from_secs(1), "{:?}", began.elapsed());
        auxin.line("cleaned up");
        wait_until("end", || !is_running(pid) && auxin.manager.running().is_empty());
        assert!(told.recv_timeout(Duration::from_secs(5)).expect("an answer").is_err());
    }

    #[test]
    fn quitting_ends_every_service() {
        let auxin = Auxin::open();
        let pid = auxin.start_service("deaf");
        auxin.manager.shutdown_all();
        wait_until("end", || !is_running(pid));
    }

    /// Not a test by itself either, but a service that starts the one above and ends. (What `start /b` starts would do too,
    /// but it's deaf to a Ctrl-C.)
    #[test]
    fn wrapper() {
        if std::env::var_os("AUXIN_TEST_WRAPPER").is_some() {
            let mut service = Command::new(std::env::current_exe().unwrap());
            let _ = service.args(["--exact", "process::on_windows::service", "--nocapture"]).spawn();
        }
    }

    #[test]
    fn quitting_ends_what_finished_services_left_running() {
        let auxin = Auxin::open();
        let command = format!("\"{}\" --exact process::on_windows::wrapper", std::env::current_exe().unwrap().display());
        let left = ["tidy", "deaf"].map(|kind| {
            let env = [("AUXIN_TEST_WRAPPER", "1"), ("AUXIN_TEST_SERVICE", kind)].map(|(k, v)| (k.to_string(), v.to_string())).to_vec();
            auxin.start(&command, StartSpec { env, ..Default::default() });
            let pid: u32 = auxin.line(&format!("{kind} ")).parse().unwrap();
            wait_until("end", || auxin.manager.running().is_empty());
            pid
        });
        // It has finished as far as Auxin goes, which lets the rest be.
        assert_eq!(auxin.manager.stop("s"), Err("not running".into()));
        assert!(left.iter().all(|&pid| is_running(pid)));
        auxin.manager.shutdown_all();
        auxin.line("cleaned up");
        wait_until("end of all", || !left.iter().any(|&pid| is_running(pid)));
    }

    #[test]
    fn a_variable_is_found_whatever_its_case() {
        let vars = [("Path".to_string(), r"C:\Windows".to_string())];
        assert_eq!(find_var(&vars, "PATH"), Some(r"C:\Windows"));
        assert_eq!(find_var(&vars, "PATHEXT"), None);
    }

    #[test]
    fn the_programs_of_a_virtualenv_come_first() {
        let auxin = Auxin::open();
        let venv = auxin.dir.path().join(".venv");
        auxin.write(r".venv\Scripts\python.cmd", "@echo python of %VIRTUAL_ENV%\r\n@echo path %PATH%\r\n");
        auxin.start("python", StartSpec { venv: Some(venv.to_string_lossy().into()), ..Default::default() });
        assert_eq!(Path::new(&auxin.line("python of ")), venv);
        assert_eq!(auxin.line("path "), format!(r"{}\Scripts;{}", venv.display(), std::env::var("PATH").unwrap()));
    }
}
