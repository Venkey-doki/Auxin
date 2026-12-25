//! `auxin run`: a service in this terminal, which the app shows as running and gets the traces of.

use crate::client::request;
use crate::error::Error;
use crate::no_proxy;
use crate::output::{Out, YELLOW, plain_lines};
use serde_json::{Value, json};
use std::ffi::{OsStr, OsString};
use std::path::PathBuf;
use std::process::{Child, Command, ExitStatus};
use std::sync::{Arc, Condvar, Mutex, mpsc};
use std::time::Duration;
use std::{env, io, iter, thread};

/// The app answers within milliseconds unless it hangs, and the command shouldn't have to wait for that.
const PATIENCE: Duration = Duration::from_secs(2);
/// How often to look whether an app that closed is back.
const RETRY: Duration = Duration::from_secs(1);

/// Runs the command and returns its exit code. The app only watches: the command runs whether it's
/// closed, closes or hangs.
pub fn run(name: Option<&str>, command: &[OsString]) -> Result<i32, Error> {
    let (folder, linked) = folders();
    let named = |folder: &str| name.map_or(json!({ "cwd": folder }), |name| json!({ "cwd": folder, "name": name }));
    let mut service = named(&folder);
    let mut answer = ask("run.env", service.clone());
    // The app may know this folder by the path that leads through a link.
    if let (Ok(settings), Some(linked)) = (&answer, linked)
        && settings["service"].is_null()
    {
        service = named(&linked);
        answer = ask("run.env", service.clone());
    }

    let answered = answer.is_ok();
    let settings = match answer {
        Ok(settings) => settings,
        // Only the user can say which service is meant.
        Err(Error::Refused(refusal)) if refusal.code == "unknown_target" || refusal.code == "bad_args" => return Err(Error::Refused(refusal)),
        Err(error) => {
            let why = match error {
                Error::Refused(refusal) => refusal.message,
                Error::Broken(message) => message,
                _ => "Auxin isn't running.".into(),
            };
            warn(&format!("{why} This run isn't traced."));
            Value::Null
        }
    };
    let shows = !answered || !settings["service"].is_null();
    if !shows {
        warn("This folder isn't a service in Auxin, so this run won't show there. Say which service it is with --name.");
    }

    let mut child = start(command, additions(&settings["env"], |name| env::var_os(name).is_some()))?;
    let link = Arc::new(Link::default());
    if shows {
        service["command"] = json!(command.iter().map(|word| word.to_string_lossy()).collect::<Vec<_>>().join(" "));
        service["pid"] = json!(child.id());
        let link = link.clone();
        thread::spawn(move || link.keep(&service, answered));
    } else {
        link.set(State::Gone);
    }
    let ended = child.wait();
    signals::command_ended();
    let code = exit_code(ended.map_err(|e| Error::Broken(format!("Lost track of the command: {e}")))?);
    link.report(code);
    Ok(code)
}

fn warn(message: &str) {
    let mut out = Out::stderr();
    let label = out.paint(YELLOW, "warning:");
    // With stderr gone, there is nobody left to warn.
    let _ = out.line(&format!("{label} {}", plain_lines(message).replace('\n', " ")));
}

/// The app's answer, if it comes soon.
fn ask(cmd: &'static str, args: Value) -> Result<Value, Error> {
    let (tell, told) = mpsc::channel();
    thread::spawn(move || tell.send(request(cmd, args, |_, _| Ok(()))));
    told.recv_timeout(PATIENCE).unwrap_or_else(|_| Err(Error::Broken("Auxin isn't answering.".into())))
}

/// This folder's real path, and the one the shell shows if that leads through a link.
fn folders() -> (String, Option<String>) {
    let real = env::current_dir().unwrap_or_default();
    let shown = env::var_os("PWD").map(PathBuf::from).filter(|shown| *shown != real && shown.canonicalize().is_ok_and(|path| path == real));
    (real.to_string_lossy().into_owned(), shown.map(|path| path.to_string_lossy().into_owned()))
}

/// The app's variables for tracing, without those that are `set` in this terminal or belong with one that is: another
/// receiver's address doesn't go with our protocol, nor another Langfuse with our placeholder keys. The app sends no
/// others, and with NODE_OPTIONS, say, the command would run any program that the answer names.
fn additions(variables: &Value, set: impl Fn(&str) -> bool) -> Vec<(&str, &str)> {
    let traces = |(name, _): &(&str, &str)| name.starts_with("OTEL_") || name.starts_with("LANGFUSE_");
    let all = || variables.as_array().into_iter().flatten().filter_map(|pair| Some((pair[0].as_str()?, pair[1].as_str()?))).filter(traces);
    let exports = set("OTEL_EXPORTER_OTLP_ENDPOINT") || set("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT");
    let langfuse = all().any(|(name, _)| name.starts_with("LANGFUSE_") && set(name));
    let taken = |name: &str| set(name) || (exports && name.starts_with("OTEL_EXPORTER_OTLP_")) || (langfuse && name.starts_with("LANGFUSE_"));
    all().filter(|(name, _)| !taken(name)).collect()
}

fn start(command: &[OsString], variables: Vec<(&str, &str)>) -> Result<Child, Error> {
    let name = &command[0];
    let signals = signals::Held::new().map_err(|e| Error::Broken(format!("Can't run a command: {e}")))?;
    let direct = no_proxy::direct(variables.iter().copied(), |name| env::var(name).ok());
    let child = Command::new(program(name)).args(&command[1..]).envs(variables).envs(direct).spawn().map_err(|e| {
        let name = name.to_string_lossy();
        Error::Broken(match e.kind() {
            io::ErrorKind::NotFound => format!("There is no command \"{name}\"."),
            _ => format!("Can't run \"{name}\": {e}"),
        })
    })?;
    signals.pass_on_to(child.id());
    Ok(child)
}

#[cfg(unix)]
fn program(name: &OsStr) -> OsString {
    name.into()
}

/// By itself, Windows only finds .exe files, but npm and many others are .cmd files.
#[cfg(windows)]
fn program(name: &OsStr) -> OsString {
    let extensions = env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".into());
    find(name, &env::var_os("PATH").unwrap_or_default(), &extensions).map_or(name.into(), PathBuf::into_os_string)
}

/// Looks for a program that was named without its extension.
#[cfg(any(windows, test))]
fn find(name: &OsStr, path: &OsStr, extensions: &str) -> Option<PathBuf> {
    let is_path = PathBuf::from(name).components().count() > 1;
    let folders = if is_path { vec![PathBuf::new()] } else { env::split_paths(path).collect() };
    let with = |folder: &PathBuf, extension: &str| {
        let mut file = folder.join(name).into_os_string();
        file.push(extension);
        PathBuf::from(file)
    };
    folders.iter().find_map(|folder| extensions.split(';').map(|extension| with(folder, extension)).find(|file| file.is_file()))
}

/// As a shell gives it: 128 and the signal, for a command that died of one.
fn exit_code(status: ExitStatus) -> i32 {
    #[cfg(unix)]
    let killed = std::os::unix::process::ExitStatusExt::signal(&status).map(|signal| 128 + signal);
    #[cfg(windows)]
    let killed = None;
    status.code().or(killed).unwrap_or(1)
}

/// The app's side of this run. It shows the service as running for as long as the connection stays open.
#[derive(Default)]
struct Link {
    state: Mutex<State>,
    changed: Condvar,
}

#[derive(Default, PartialEq)]
enum State {
    #[default]
    Asking,
    /// The app shows it, under this registration.
    Shown(String),
    Gone,
}

impl Link {
    fn set(&self, state: State) {
        *self.state.lock().unwrap() = state;
        self.changed.notify_all();
    }

    /// Keeps the service in the app until the command ends, also when the app closes and is opened again.
    /// If the app doesn't want it, `warns` why, but only the first time.
    fn keep(&self, service: &Value, warns: bool) {
        for warns in iter::once(warns).chain(iter::repeat(false)) {
            self.set(State::Asking);
            let ended = request("run.register", service.clone(), |event, data| {
                if let ("registered", Some(registration)) = (event, data["registration"].as_str()) {
                    self.set(State::Shown(registration.into()));
                }
                Ok(())
            });
            self.set(State::Gone);
            match ended {
                Ok(_) => return,
                Err(Error::Refused(refusal)) if refusal.code != "not_ready" => {
                    if warns {
                        warn(&refusal.message);
                    }
                    return;
                }
                Err(_) => thread::sleep(RETRY),
            }
        }
    }

    /// Tells the app how the command ended.
    fn report(&self, code: i32) {
        // A command that ends at once can be faster than the app's answer.
        let state = self.changed.wait_timeout_while(self.state.lock().unwrap(), PATIENCE, |state| *state == State::Asking).unwrap().0;
        if let State::Shown(registration) = &*state {
            let _ = ask("run.exit", json!({ "registration": registration, "code": code }));
        }
    }
}

/// Keeps this tool alive for as long as the command runs, and passes on the signals meant for the command.
#[cfg(unix)]
mod signals {
    use std::ffi::c_void;
    use std::io::{PipeReader, Read, Result, Write, pipe};
    use std::os::fd::IntoRawFd;
    use std::os::unix::process::ExitStatusExt;
    use std::process::{Child, Command, Stdio};
    use std::ptr::{null, null_mut};
    use std::sync::atomic::{AtomicI32, Ordering::SeqCst};
    use std::thread;
    use std::time::Duration;

    unsafe extern "C" {
        fn sigaction(number: i32, new: *const Action, old: *mut Action) -> i32;
        fn kill(pid: i32, number: i32) -> i32;
        fn getpgid(pid: i32) -> i32;
        fn write(file: i32, bytes: *const c_void, count: usize) -> isize;
    }

    /// The system's `struct sigaction`. macOS's ends at the flags.
    #[repr(C)]
    #[derive(Default)]
    struct Action {
        handler: usize,
        blocked: SignalSet,
        flags: i32,
        restorer: usize,
    }
    #[cfg(target_os = "linux")]
    type SignalSet = [u64; 16];
    #[cfg(not(target_os = "linux"))]
    type SignalSet = u32;

    const SA_RESTART: i32 = if cfg!(target_os = "linux") { 0x1000_0000 } else { 2 };
    const SIG_IGN: usize = 1;
    /// Those that would end this tool: SIGHUP, SIGINT, SIGQUIT, SIGTERM, SIGUSR1 and SIGUSR2.
    const PASSED_ON: [i32; 6] = if cfg!(target_os = "linux") { [1, 2, 3, 15, 10, 12] } else { [1, 2, 3, 15, 30, 31] };

    /// The command's process, or 0 while there is none.
    static COMMAND: AtomicI32 = AtomicI32::new(0);
    /// Where the handler writes down what has come.
    static NOTES: AtomicI32 = AtomicI32::new(-1);
    /// Added to the number of a signal that came before there was a command.
    const EARLY: u8 = 0x80;

    /// Signals that wait until there is a command to pass them on to.
    pub struct Held {
        notes: PipeReader,
        witness: Option<Child>,
    }

    impl Held {
        pub fn new() -> Result<Self> {
            let (notes, writer) = pipe()?;
            NOTES.store(writer.into_raw_fd(), SeqCst);
            let ours = Action { handler: received as extern "C" fn(i32) as usize, flags: SA_RESTART, ..Action::default() };
            for number in PASSED_ON {
                let mut before = Action::default();
                // SAFETY: the handler sticks to what a signal handler may do, atomics and system calls.
                unsafe {
                    sigaction(number, null(), &raw mut before);
                    // One that is ignored, as under nohup, stays ignored: here, and by the command, which inherits that.
                    if before.handler != SIG_IGN {
                        sigaction(number, &raw const ours, null_mut());
                    }
                }
            }
            Ok(Self { notes, witness: witness() })
        }

        pub fn pass_on_to(self, command: u32) {
            COMMAND.store(command.cast_signed(), SeqCst);
            thread::spawn(move || self.pass_on());
        }

        /// Ctrl-C and `kill 0` go to everything in the terminal, so the command has them already, and many tools take
        /// a second one as an order to quit without cleaning up. The system doesn't say whether a signal was for this
        /// process alone. So there is one more next to the command, of no other use: a signal for everything ends it.
        /// A command that has moved to a group of its own, as GNU `timeout` does, isn't part of everything.
        fn pass_on(mut self) {
            let mut note = [0];
            while self.notes.read_exact(&mut note).is_ok() {
                let number = i32::from(note[0] & !EARLY);
                let ended_by = self.witness.as_mut().and_then(end_of);
                if ended_by.is_some() || self.witness.is_none() {
                    self.witness = witness();
                }
                let command = COMMAND.load(SeqCst);
                // SAFETY: system calls without pointers.
                let next_to_us = unsafe { getpgid(command) == getpgid(0) };
                if command != 0 && (ended_by != Some(number) || note[0] & EARLY != 0 || !next_to_us) {
                    // SAFETY: a system call without pointers.
                    unsafe { kill(command, number) };
                }
            }
        }
    }

    extern "C" fn received(number: i32) {
        let early = if COMMAND.load(SeqCst) == 0 { EARLY } else { 0 };
        let note = number.to_le_bytes()[0] | early;
        // SAFETY: a system call that reads the one byte.
        unsafe { write(NOTES.load(SeqCst), (&raw const note).cast(), 1) };
    }

    /// Ends with the number of the signal it gets. Not simply by that signal: macOS writes a crash report for what
    /// SIGQUIT ends. Until then it answers each line it reads. It also ends when this tool is gone, however that comes
    /// about, as there is nothing left to read then.
    const WITNESS: &str = r#"for s; do trap "exit $s" $s; done; echo; while read -r _; do echo; done"#;

    fn witness() -> Option<Child> {
        let mut sh = Command::new("sh");
        sh.args(["-c", WITNESS, "sh"]).args(PASSED_ON.map(|number| number.to_string()));
        let mut sh = sh.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().ok()?;
        // It's no use before it says that it's ready.
        sh.stdout.as_mut()?.read_exact(&mut [0]).ok()?;
        Some(sh)
    }

    /// The signal that ended the witness, if any. It's asked, because on a busy machine it can take any time to end.
    fn end_of(witness: &mut Child) -> Option<i32> {
        // The system may still be going round with the signal.
        thread::sleep(Duration::from_millis(20));
        let (Some(question), Some(answer)) = (&mut witness.stdin, &mut witness.stdout) else { return None };
        if question.write_all(b"\n").and_then(|()| answer.read_exact(&mut [0])).is_ok() {
            return None;
        }
        let status = witness.wait().ok()?;
        status.code().or(status.signal())
    }

    pub fn command_ended() {
        COMMAND.store(0, SeqCst);
    }
}

/// Everything in a console gets Ctrl-C, so the command does as well; this tool only has to survive it.
#[cfg(windows)]
mod signals {
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn SetConsoleCtrlHandler(handler: Option<extern "system" fn(u32) -> i32>, add: i32) -> i32;
    }

    pub struct Held;

    impl Held {
        pub fn new() -> std::io::Result<Self> {
            // SAFETY: the handler is a plain function that is always there.
            unsafe { SetConsoleCtrlHandler(Some(received), 1) };
            Ok(Self)
        }

        pub fn pass_on_to(self, _command: u32) {}
    }

    /// Says whether that settles it: for Ctrl-C (0) and Ctrl-Break (1), but not when the console closes.
    extern "system" fn received(event: u32) -> i32 {
        i32::from(event < 2)
    }

    pub fn command_ended() {}
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_belongs_with_a_variable_of_the_terminal_stays_out_too() {
        let from_app = json!([
            ["OTEL_EXPORTER_OTLP_ENDPOINT", "http://127.0.0.1:4318"],
            ["OTEL_EXPORTER_OTLP_PROTOCOL", "http/protobuf"],
            ["OTEL_SERVICE_NAME", "orders"],
            ["LANGFUSE_BASE_URL", "http://127.0.0.1:4318"],
            ["LANGFUSE_PUBLIC_KEY", "auxin-placeholder"],
        ]);
        let added = |set: &[&str]| additions(&from_app, |name| set.contains(&name)).into_iter().map(|(name, _)| name).collect::<Vec<_>>();
        let all = ["OTEL_EXPORTER_OTLP_ENDPOINT", "OTEL_EXPORTER_OTLP_PROTOCOL", "OTEL_SERVICE_NAME", "LANGFUSE_BASE_URL", "LANGFUSE_PUBLIC_KEY"];
        assert_eq!(added(&[]), all);
        assert_eq!(added(&["OTEL_SERVICE_NAME"]), [all[0], all[1], all[3], all[4]]);
        // A collector of the user's own may not speak our protocol.
        for endpoint in ["OTEL_EXPORTER_OTLP_ENDPOINT", "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT"] {
            assert_eq!(added(&[endpoint]), all[2..], "{endpoint}");
        }
        assert_eq!(added(&["OTEL_EXPORTER_OTLP_PROTOCOL"]), [all[0], all[2], all[3], all[4]]);
        // Placeholder keys mustn't go to the user's Langfuse, nor its keys to us.
        for own in ["LANGFUSE_BASE_URL", "LANGFUSE_PUBLIC_KEY"] {
            assert_eq!(added(&[own]), all[..3], "{own}");
        }
        assert_eq!(added(&["LANGFUSE_DEBUG"]), all);
        assert_eq!(additions(&json!(null), |_| false), []);
    }

    #[test]
    fn a_program_named_without_its_extension_is_found() {
        let dir = env::temp_dir().join(format!("auxin-find-{}", std::process::id()));
        let (first, second) = (dir.join("first"), dir.join("second"));
        std::fs::create_dir_all(first.join("tool.exe")).unwrap();
        std::fs::create_dir_all(&second).unwrap();
        for file in ["npm", "npm.cmd", "tool.cmd", "python3.11.exe"] {
            std::fs::write(second.join(file), "").unwrap();
        }
        let path = env::join_paths([&first, &second]).unwrap();
        let found = |name: &OsStr| find(name, &path, ".exe;.cmd");
        assert_eq!(found("npm".as_ref()), Some(second.join("npm.cmd")), "npm itself is a script for other shells");
        assert_eq!(found("tool".as_ref()), Some(second.join("tool.cmd")), "a folder is no program");
        assert_eq!(found("python3.11".as_ref()), Some(second.join("python3.11.exe")));
        assert_eq!(found("npm.cmd".as_ref()), None, "Windows finds that by itself");
        assert_eq!(found(first.join("../second/npm").as_os_str()), Some(first.join("../second/npm.cmd")));
        assert_eq!(found("no-such-tool".as_ref()), None);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
