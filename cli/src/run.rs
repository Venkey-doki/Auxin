//! `auxin run`: a service in this terminal, which the app shows as running and gets the traces of.

use crate::client::request;
use crate::error::Error;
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

/// The app's variables, without those that are `set` in this terminal or belong with one that is: another
/// receiver's address doesn't go with our protocol, nor another Langfuse with our placeholder keys.
fn additions(variables: &Value, set: impl Fn(&str) -> bool) -> Vec<(&str, &str)> {
    let all = || variables.as_array().into_iter().flatten().filter_map(|pair| Some((pair[0].as_str()?, pair[1].as_str()?)));
    let exports = set("OTEL_EXPORTER_OTLP_ENDPOINT") || set("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT");
    let langfuse = all().any(|(name, _)| name.starts_with("LANGFUSE_") && set(name));
    let taken = |name: &str| set(name) || (exports && name.starts_with("OTEL_EXPORTER_OTLP_")) || (langfuse && name.starts_with("LANGFUSE_"));
    all().filter(|(name, _)| !taken(name)).collect()
}

fn start(command: &[OsString], variables: Vec<(&str, &str)>) -> Result<Child, Error> {
    let name = &command[0];
    signals::leave_to_command();
    let child = Command::new(program(name)).args(&command[1..]).envs(variables).spawn().map_err(|e| {
        let name = name.to_string_lossy();
        Error::Broken(match e.kind() {
            io::ErrorKind::NotFound => format!("There is no command \"{name}\"."),
            _ => format!("Can't run \"{name}\": {e}"),
        })
    })?;
    signals::command_started(child.id());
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
    use std::fs::File;
    use std::os::fd::IntoRawFd;
    use std::ptr::{null, null_mut};
    use std::sync::atomic::{AtomicI32, Ordering::SeqCst};

    unsafe extern "C" {
        fn sigaction(number: i32, new: *const Action, old: *mut Action) -> i32;
        fn kill(pid: i32, number: i32) -> i32;
        fn getpgrp() -> i32;
        fn tcgetpgrp(terminal: i32) -> i32;
        #[cfg(not(target_os = "linux"))]
        fn getsid(pid: i32) -> i32;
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

    /// SA_RESTART, and SA_SIGINFO for a handler that is told where the signal came from.
    const FLAGS: i32 = if cfg!(target_os = "linux") { 0x1000_0000 | 4 } else { 2 | 0x40 };
    const SIG_IGN: usize = 1;
    const SIGINT: i32 = 2;
    const SIGQUIT: i32 = 3;
    /// Those that would end this tool: also SIGHUP, SIGTERM, SIGUSR1 and SIGUSR2.
    const PASSED_ON: [i32; 6] = if cfg!(target_os = "linux") { [1, SIGINT, SIGQUIT, 15, 10, 12] } else { [1, SIGINT, SIGQUIT, 15, 30, 31] };

    /// The command's process, or 0 while there is none.
    static COMMAND: AtomicI32 = AtomicI32::new(0);
    /// The signal to pass on, or 0. It waits here if the command is only just starting.
    static WAITING: AtomicI32 = AtomicI32::new(0);
    static TERMINAL: AtomicI32 = AtomicI32::new(-1);

    pub fn leave_to_command() {
        if let Ok(terminal) = File::open("/dev/tty") {
            TERMINAL.store(terminal.into_raw_fd(), SeqCst);
        }
        let ours = Action { handler: received as extern "C" fn(i32, *const i32, usize) as usize, flags: FLAGS, ..Action::default() };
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
    }

    pub fn command_started(pid: u32) {
        COMMAND.store(pid.cast_signed(), SeqCst);
        pass_on();
    }

    pub fn command_ended() {
        COMMAND.store(0, SeqCst);
    }

    /// `info` is the system's `siginfo_t`, which begins with the numbers si_signo, si_errno and si_code.
    extern "C" fn received(number: i32, info: *const i32, _context: usize) {
        // SAFETY: system calls without pointers; without a terminal, there is no group to find.
        let in_foreground = || unsafe { tcgetpgrp(TERMINAL.load(SeqCst)) == getpgrp() };
        // The terminal sends Ctrl-C to everything in its foreground, so the command has it already.
        // Many tools take a second one as an order to quit without cleaning up.
        // SAFETY: the system hands over a siginfo_t that is valid while this runs.
        let typed = (number == SIGINT || number == SIGQUIT) && in_foreground() && unsafe { is_from_terminal(info) };
        if !typed || COMMAND.load(SeqCst) == 0 {
            WAITING.store(number, SeqCst);
            pass_on();
        }
    }

    /// Whether a key caused it, and not another program that wants this one to end.
    #[cfg(target_os = "linux")]
    unsafe fn is_from_terminal(info: *const i32) -> bool {
        // SAFETY: up to the caller. si_code is above 0 for what the kernel sends by itself.
        unsafe { *info.add(2) > 0 }
    }

    /// Whether a key caused it, and not another program that wants this one to end.
    ///
    /// macOS doesn't tell the two apart. It names a sender for both, and for a key that is the program that
    /// shows the terminal, which is never in the terminal's own session. Scripts that stop what they started
    /// are. This does take a `kill -INT` from another terminal for a key.
    #[cfg(not(target_os = "linux"))]
    unsafe fn is_from_terminal(info: *const i32) -> bool {
        // SAFETY: up to the caller. si_pid follows si_code.
        let session = unsafe { getsid(*info.add(3)) };
        // -1 if the sender is gone already, as `kill` is at once. A terminal stays.
        // SAFETY: a system call without pointers.
        session != -1 && session != unsafe { getsid(0) }
    }

    fn pass_on() {
        let command = COMMAND.load(SeqCst);
        if command != 0 {
            let number = WAITING.swap(0, SeqCst);
            // SAFETY: a system call without pointers. Signal 0 does nothing.
            unsafe { kill(command, number) };
        }
    }
}

/// Everything in a console gets Ctrl-C, so the command does as well; this tool only has to survive it.
#[cfg(windows)]
mod signals {
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn SetConsoleCtrlHandler(handler: Option<extern "system" fn(u32) -> i32>, add: i32) -> i32;
    }

    pub fn leave_to_command() {
        // SAFETY: the handler is a plain function that is always there.
        unsafe { SetConsoleCtrlHandler(Some(received), 1) };
    }

    /// Says whether that settles it: for Ctrl-C (0) and Ctrl-Break (1), but not when the console closes.
    extern "system" fn received(event: u32) -> i32 {
        i32::from(event < 2)
    }

    pub fn command_started(_pid: u32) {}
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
