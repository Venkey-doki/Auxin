//! The real binary against the app's real socket, on every system: only the window is played by
//! these tests. What the binary makes of each answer is covered by cli.rs.

#[allow(dead_code)]
#[path = "../../src-tauri/src/control.rs"]
mod control;

use control::{CLOSED, Control, REQUEST};
use serde_json::{Value, json};
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Output, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, mpsc};
use std::time::Duration;
use tokio::runtime::Runtime;

struct App {
    runtime: Runtime,
    control: Arc<Control>,
    address: PathBuf,
    folder: PathBuf,
    told: mpsc::Receiver<(String, Value)>,
}

impl App {
    fn start() -> App {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let name = format!("auxin-app-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed));
        let folder = std::env::temp_dir().join(&name);
        let address = if cfg!(windows) { format!(r"\\.\pipe\{name}").into() } else { folder.join("s") };
        let (tell, told) = mpsc::channel();
        let control = Control::new(move |event, payload| drop(tell.send((event.to_string(), payload))));
        control.window_ready();

        let runtime = Runtime::new().unwrap();
        let mut running = Box::pin(control.clone().run(address.clone()));
        // It listens as soon as it runs; the time limit only gets control back.
        let _ = runtime.block_on(async { tokio::time::timeout(Duration::from_millis(1), &mut running).await });
        runtime.spawn(running);
        App { runtime, control, address, folder, told }
    }

    fn auxin(&self, args: &[&str]) -> Child {
        let mut command = Command::new(env!("CARGO_BIN_EXE_auxin-cli"));
        command.args(args).env("AUXIN_SOCKET", &self.address).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        command.spawn().unwrap()
    }

    fn next(&self) -> (String, Value) {
        self.told.recv_timeout(Duration::from_secs(10)).expect("the window is told something")
    }

    /// The next request, taken on by the window. Returns its call.
    fn request(&self, cmd: &str, args: Value) -> u64 {
        let (call, request) = self.any_request();
        assert_eq!((&request["cmd"], &request["args"]), (&json!(cmd), &args));
        call
    }

    fn any_request(&self) -> (u64, Value) {
        let (event, request) = self.next();
        assert_eq!(event, REQUEST);
        let call = request["call"].as_u64().unwrap();
        assert!(self.control.take(call));
        (call, request)
    }

    /// Runs this same tool as a service, on every system a command that is sure to be there. Returns once the
    /// window has said what it needs to know to start.
    fn run(&self, args: &[&str]) -> Child {
        let run = self.auxin(&[&["run", "--name", "orders", "--", env!("CARGO_BIN_EXE_auxin-cli")], args].concat());
        let call = self.request("run.env", json!({ "cwd": std::env::current_dir().unwrap(), "name": "orders" }));
        self.reply(call, json!({ "ok": true, "result": { "service": { "id": "/orders", "name": "orders" }, "env": [] } }), true);
        run
    }

    fn reply(&self, call: u64, reply: Value, last: bool) {
        assert!(self.runtime.block_on(self.control.reply(call, vec![reply.as_object().unwrap().clone()], last)));
    }
}

impl Drop for App {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.folder);
    }
}

/// Exit code, stdout and stderr.
fn ended(child: Child) -> (Option<i32>, String, String) {
    let Output { status, stdout, stderr } = child.wait_with_output().unwrap();
    (status.code(), String::from_utf8(stdout).unwrap(), String::from_utf8(stderr).unwrap())
}

#[test]
fn up_reports_each_step_and_the_result() {
    let app = App::start();
    let up = app.auxin(&["up", "checkout"]);
    let call = app.request("up", json!({ "target": "checkout" }));
    app.reply(call, json!({ "event": "stage", "data": { "stage": 1, "of": 1, "services": ["orders"] } }), false);
    app.reply(call, json!({ "event": "ready", "data": { "service": "orders" } }), false);
    app.reply(call, json!({ "ok": true, "result": { "services": ["orders"] } }), true);
    assert_eq!(ended(up), (Some(0), "Starting orders\n  ✓ orders is ready\n1 service is ready.\n".into(), String::new()));
}

#[test]
fn a_refusal_reaches_the_user_with_its_suggestions() {
    let app = App::start();
    let down = app.auxin(&["down", "chekout"]);
    let call = app.request("down", json!({ "target": "chekout" }));
    app.reply(call, json!({ "ok": false, "error": { "code": "unknown_target", "message": "No such group", "suggestions": ["checkout"] } }), true);
    assert_eq!(ended(down), (Some(2), String::new(), "error: No such group\nDid you mean: checkout?\n".into()));
}

#[test]
fn ending_the_command_cancels_what_it_asked_for() {
    let app = App::start();
    let mut logs = app.auxin(&["logs", "-f"]);
    let call = app.request("logs", json!({ "follow": true, "tail": 100 }));
    app.reply(call, json!({ "event": "log", "data": { "service": "web", "stream": "stdout", "text": "hello", "ts": 1 } }), false);
    let mut line = String::new();
    BufReader::new(logs.stdout.take().unwrap()).read_line(&mut line).unwrap();
    assert_eq!(line, "web | hello\n");
    logs.kill().unwrap();
    logs.wait().unwrap();
    assert_eq!(app.next(), (CLOSED.to_string(), json!(call)));
}

#[test]
fn a_flow_that_fails_is_shown_and_ends_with_exit_code_1() {
    let app = App::start();
    let run = app.auxin(&["flow", "run", "checkout", "--wait"]);
    let call = app.request("flow.run", json!({ "flow": "checkout", "wait": true }));
    app.reply(call, json!({ "event": "step", "data": { "name": "Pay", "state": "failed", "status": 500, "ms": 7 } }), false);
    app.reply(call, json!({ "ok": true, "result": { "passed": false, "record": { "flow": "Checkout" } } }), true);
    assert_eq!(ended(run), (Some(1), "✗ Pay  500  7 ms\n\nCheckout failed.\n".into(), String::new()));
}

#[test]
fn a_run_is_registered_until_its_command_ends() {
    let app = App::start();
    let run = app.run(&["--version"]);
    let (registration, request) = app.any_request();
    assert_eq!((&request["cmd"], &request["args"]["name"]), (&json!("run.register"), &json!("orders")));
    app.reply(registration, json!({ "event": "registered", "data": { "registration": "r1" } }), false);
    let exit = app.request("run.exit", json!({ "registration": "r1", "code": 0 }));
    app.reply(registration, json!({ "ok": true, "result": {} }), true);
    app.reply(exit, json!({ "ok": true, "result": {} }), true);
    assert_eq!(ended(run), (Some(0), format!("auxin {}\n", env!("CARGO_PKG_VERSION")), String::new()));
}

#[test]
fn a_run_that_is_killed_is_no_longer_registered() {
    let app = App::start();
    // The command asks for something too, and goes on without its `auxin run`.
    let mut run = app.run(&["logs", "-f"]);
    let requests = [app.any_request(), app.any_request()];
    let (registration, _) = requests.iter().find(|(_, request)| request["cmd"] == "run.register").expect("a registration");
    app.reply(*registration, json!({ "event": "registered", "data": { "registration": "r1" } }), false);
    run.kill().unwrap();
    run.wait().unwrap();
    assert_eq!(app.next(), (CLOSED.to_string(), json!(registration)));
}

#[test]
fn a_window_that_is_still_loading_is_reported_at_once() {
    let app = App::start();
    app.control.window_left();
    assert_eq!(ended(app.auxin(&["status"])), (Some(2), String::new(), "error: Auxin is still opening. Try again in a moment.\n".into()));
}

#[test]
fn an_app_that_is_gone_is_not_running() {
    let mut app = App::start();
    // Its socket stays behind, as after a crash.
    std::mem::replace(&mut app.runtime, Runtime::new().unwrap()).shutdown_timeout(Duration::from_secs(5));
    let closed = (Some(2), String::new(), "error: Auxin isn't running. Open the app and try again.\n".to_string());
    // A process that another test is starting can hold a copy of the socket for a moment.
    assert!((0..100).any(|_| ended(app.auxin(&["status"])) == closed));
}
