//! Runs the real binary. The app is always a fake one: every run sets AUXIN_SOCKET, so these
//! tests never reach an Auxin that happens to be open on this machine.

use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};

/// A short-lived folder. Short names, because a socket path may only be about 100 bytes.
struct Dir(PathBuf);

impl Dir {
    fn new() -> Dir {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let dir = std::env::temp_dir().join(format!("auxin-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
        std::fs::create_dir_all(&dir).unwrap();
        Dir(dir)
    }
}

impl Drop for Dir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn auxin(socket: &Path, args: &[&str]) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_auxin-cli"));
    command.args(args).env("AUXIN_SOCKET", socket).env("TERM", "xterm").env_remove("NO_COLOR").stdin(Stdio::null());
    command
}

fn stdout(output: &Output) -> String {
    String::from_utf8(output.stdout.clone()).unwrap()
}

fn stderr(output: &Output) -> String {
    String::from_utf8(output.stderr.clone()).unwrap()
}

#[test]
fn every_command_says_the_app_is_closed_and_exits_2() {
    let dir = Dir::new();
    for args in [&["up", "checkout"][..], &["down"], &["status"], &["status", "--json"], &["logs", "-f"], &["flow", "run", "checkout"]] {
        let output = auxin(&dir.0.join("none"), args).output().unwrap();
        assert_eq!(output.status.code(), Some(2), "{args:?}");
        assert_eq!(stderr(&output), "error: Auxin isn't running. Open the app and try again.\n", "{args:?}");
        assert_eq!(stdout(&output), "", "{args:?}");
    }
}

#[test]
fn bad_arguments_exit_2_and_help_exits_0() {
    let dir = Dir::new();
    for (args, reason) in
        [(&[][..], "Usage: auxin <COMMAND>"), (&["restart"], "'restart'"), (&["logs", "--tail", "many"], "'many'"), (&["flow", "run"], "<NAME>")]
    {
        let output = auxin(&dir.0.join("none"), args).output().unwrap();
        assert_eq!(output.status.code(), Some(2), "{args:?}");
        assert!(stderr(&output).contains(reason), "{args:?}: {}", stderr(&output));
    }
    let help = auxin(&dir.0.join("none"), &["--help"]).output().unwrap();
    assert_eq!(help.status.code(), Some(0));
    for command in ["up", "down", "status", "logs", "run", "flow"] {
        assert!(stdout(&help).contains(&format!("\n  {command} ")), "{command} is in the help");
    }
}

// The standard library can serve a Unix socket but not a named pipe, so on Windows only the
// tests above run.
#[cfg(unix)]
mod with_the_app {
    use super::*;
    use serde_json::{Value, json};
    use std::ffi::{CStr, c_char};
    use std::fs::{File, OpenOptions};
    use std::io::{BufRead, BufReader, Read, Write};
    use std::os::fd::FromRawFd;
    use std::os::unix::net::{UnixListener, UnixStream};
    use std::os::unix::process::CommandExt;
    use std::sync::{Arc, Mutex, mpsc};
    use std::thread;

    /// The app's end of one connection.
    struct Conn {
        stream: UnixStream,
        id: Value,
    }

    impl Conn {
        /// False once the client has gone.
        fn send(&mut self, line: Value) -> bool {
            self.stream.write_all(format!("{line}\n").as_bytes()).is_ok()
        }
        fn event(&mut self, name: &str, data: Value) -> bool {
            let id = self.id.clone();
            self.send(json!({ "id": id, "event": name, "data": data }))
        }
        fn log(&mut self, service: &str, stream: &str, text: &str) -> bool {
            self.event("log", json!({ "service": service, "stream": stream, "text": text, "ts": 1_700_000_000_000_u64 }))
        }
        fn ok(&mut self, result: Value) {
            let id = self.id.clone();
            self.send(json!({ "id": id, "ok": true, "result": result }));
        }
        fn fail(&mut self, error: Value) {
            let id = self.id.clone();
            self.send(json!({ "id": id, "ok": false, "error": error }));
        }
    }

    struct App {
        dir: Dir,
        requests: Arc<Mutex<Vec<Value>>>,
    }

    impl App {
        /// `answer` gets each request, and the connection to reply on.
        fn start(answer: impl Fn(&Value, &mut Conn) + Send + 'static) -> App {
            let app = App { dir: Dir::new(), requests: Arc::default() };
            let listener = UnixListener::bind(app.socket()).unwrap();
            let requests = app.requests.clone();
            thread::spawn(move || serve(&listener, &requests, &answer));
            app
        }
        fn socket(&self) -> PathBuf {
            self.dir.0.join("s")
        }
        fn run(&self, args: &[&str]) -> Output {
            auxin(&self.socket(), args).output().unwrap()
        }
        fn requests(&self) -> Vec<Value> {
            self.requests.lock().unwrap().clone()
        }
    }

    fn serve(listener: &UnixListener, requests: &Mutex<Vec<Value>>, answer: &dyn Fn(&Value, &mut Conn)) {
        for stream in listener.incoming() {
            let stream = stream.unwrap();
            let mut line = String::new();
            BufReader::new(stream.try_clone().unwrap()).read_line(&mut line).unwrap();
            let Ok(request) = serde_json::from_str::<Value>(&line) else { continue };
            requests.lock().unwrap().push(request.clone());
            answer(&request, &mut Conn { stream, id: request["id"].clone() });
        }
    }

    // ---- up and down

    fn starts_checkout(_: &Value, conn: &mut Conn) {
        conn.event("stage", json!({ "stage": 1, "of": 2, "services": ["postgres", "redis"] }));
        conn.event("ready", json!({ "service": "redis" }));
        conn.event("ready", json!({ "service": "postgres" }));
        conn.event("stage", json!({ "stage": 2, "of": 2, "services": ["orders"] }));
        // An event that a newer app might add.
        conn.event("weather", json!({ "service": "sunny" }));
        conn.event("ready", json!({ "service": "orders" }));
        conn.ok(json!({ "services": ["postgres", "redis", "orders"] }));
    }

    #[test]
    fn up_prints_each_stage_and_exits_0_when_ready() {
        let app = App::start(starts_checkout);
        let output = app.run(&["up", "checkout"]);
        assert_eq!(
            stdout(&output),
            "Starting 1 of 2: postgres, redis\n  ✓ redis is ready\n  ✓ postgres is ready\n\
             Starting 2 of 2: orders\n  ✓ orders is ready\n3 services are ready.\n"
        );
        assert_eq!((output.status.code(), stderr(&output).as_str()), (Some(0), ""));
        assert_eq!(app.requests(), [json!({ "v": 1, "id": "1", "cmd": "up", "args": { "target": "checkout" } })]);
    }

    #[test]
    fn up_without_a_name_starts_everything() {
        let app = App::start(|_, conn| {
            conn.event("stage", json!({ "stage": 1, "of": 1, "services": ["web"] }));
            conn.ok(json!({ "services": ["web"] }));
        });
        assert_eq!(stdout(&app.run(&["up"])), "Starting web\n1 service is ready.\n");
        assert_eq!(app.requests()[0]["args"], json!({}));

        let nothing = App::start(|_, conn| conn.ok(json!({ "services": [] })));
        assert_eq!(stdout(&nothing.run(&["up"])), "Nothing to start.\n");
    }

    #[test]
    fn up_says_which_service_may_not_be_ready_and_why() {
        let why = "Waiting for port 3000. It's still running, so the start went on after 60 s.";
        let app = App::start(move |_, conn| {
            conn.event("stage", json!({ "stage": 1, "of": 2, "services": ["db"] }));
            conn.event("doubt", json!({ "service": "db", "why": why }));
            conn.event("stage", json!({ "stage": 2, "of": 2, "services": ["orders"] }));
            conn.event("ready", json!({ "service": "orders" }));
            conn.ok(json!({ "services": ["db", "orders"], "inDoubt": ["db"] }));
        });
        let output = app.run(&["up", "checkout"]);
        assert_eq!(
            stdout(&output),
            format!(
                "Starting 1 of 2: db\n  ! db may not be ready: {why}\nStarting 2 of 2: orders\n  ✓ orders is ready\n\
                 1 service is ready. This one may not be: db.\n"
            )
        );
        assert_eq!((output.status.code(), stderr(&output).as_str()), (Some(0), ""));

        let app = App::start(|_, conn| conn.ok(json!({ "services": ["db", "orders", "web"], "inDoubt": ["db", "web"] })));
        assert_eq!(stdout(&app.run(&["up"])), "1 service is ready. These may not be: db, web.\n");
        let app = App::start(|_, conn| conn.ok(json!({ "services": ["db"], "inDoubt": ["db"] })));
        assert_eq!(stdout(&app.run(&["up", "db"])), "db may not be ready.\n");
    }

    #[test]
    fn up_exits_1_and_names_the_service_that_failed() {
        let app = App::start(|_, conn| {
            conn.event("stage", json!({ "stage": 1, "of": 2, "services": ["orders"] }));
            conn.fail(json!({
                "code": "start_failed",
                "message": "The group didn't start",
                "data": { "service": "orders", "why": "crashed with exit code 1", "notStarted": ["api-gateway", "web"] }
            }));
        });
        let output = app.run(&["up", "checkout"]);
        assert_eq!(output.status.code(), Some(1));
        assert_eq!(stderr(&output), "error: orders didn't start: crashed with exit code 1\nNot started: api-gateway, web\n");
    }

    #[test]
    fn a_failure_without_details_shows_the_apps_own_words() {
        let app = App::start(|_, conn| conn.fail(json!({ "code": "start_failed", "message": "The group didn't start" })));
        let output = app.run(&["up"]);
        assert_eq!((output.status.code(), stderr(&output).as_str()), (Some(1), "error: The group didn't start\n"));
    }

    #[test]
    fn an_explanation_of_several_lines_is_shown_whole() {
        let why = "crashed:\n\u{1b}[31mError: port in use\u{1b}[0m\n  at foo\r\n10%\r100%\n";
        for (error, expected) in [
            (
                json!({ "code": "start_failed", "data": { "service": "orders", "why": why } }),
                "orders didn't start: crashed:\nError: port in use\n  at foo\n100%",
            ),
            (json!({ "code": "internal", "message": "Couldn't read the workspace.\nCheck the file." }), "Couldn't read the workspace.\nCheck the file."),
        ] {
            let app = App::start(move |_, conn| conn.fail(error.clone()));
            assert_eq!(stderr(&app.run(&["up"])), format!("error: {expected}\n"));
        }
    }

    #[test]
    fn a_start_cancelled_in_the_app_exits_1() {
        let app = App::start(|_, conn| conn.fail(json!({ "code": "cancelled", "message": "The start was cancelled" })));
        let output = app.run(&["up"]);
        assert_eq!((output.status.code(), stderr(&output).as_str()), (Some(1), "error: The start was cancelled\n"));
    }

    #[test]
    fn an_unknown_name_lists_similar_ones_and_exits_2() {
        let app = App::start(|_, conn| {
            conn.fail(json!({ "code": "unknown_target", "message": "No group or service is called \"chekout\"", "suggestions": ["checkout", "checkout-api"] }));
        });
        for command in ["up", "down", "logs"] {
            let output = app.run(&[command, "chekout"]);
            assert_eq!(output.status.code(), Some(2), "{command}");
            assert_eq!(stderr(&output), "error: No group or service is called \"chekout\"\nDid you mean: checkout, checkout-api?\n", "{command}");
        }
    }

    #[test]
    fn up_finishes_even_when_nobody_reads_its_output() {
        // Closing the connection would cancel the start, so `auxin up | head -1` must not.
        let app = App::start(|_, conn| {
            for _ in 0..200 {
                conn.event("ready", json!({ "service": "orders" }));
            }
            conn.fail(json!({ "code": "start_failed", "message": "still listening" }));
        });
        let mut child = auxin(&app.socket(), &["up"]).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
        drop(child.stdout.take());
        let output = child.wait_with_output().unwrap();
        assert_eq!((output.status.code(), stderr(&output).as_str()), (Some(1), "error: still listening\n"));
    }

    #[test]
    fn down_says_what_it_stopped() {
        let app = App::start(|request, conn| {
            conn.ok(json!({ "services": if request["args"]["target"] == "checkout" { vec!["orders", "web"] } else { vec![] } }));
        });
        assert_eq!(stdout(&app.run(&["down", "checkout"])), "Stopped orders, web.\n");
        let nothing = app.run(&["down"]);
        assert_eq!((nothing.status.code(), stdout(&nothing).as_str()), (Some(0), "Nothing was running.\n"));
        assert_eq!(app.requests()[1], json!({ "v": 1, "id": "1", "cmd": "down", "args": {} }));
    }

    #[test]
    fn help_says_how_far_down_reaches() {
        let app = App::start(|_, _| ());
        let help = |command: &str| stdout(&app.run(&[command, "--help"]));
        assert!(help("down").contains("everything Auxin started, in every workspace"), "{}", help("down"));
        for command in ["up", "logs"] {
            assert!(help(command).contains("every service of the open workspace"), "{}", help(command));
        }
    }

    // ---- status

    #[test]
    fn status_json_is_stable() {
        // The same facts twice: complete, and with fields missing, reordered and unheard of.
        let full = json!({
            "workspace": { "name": "shop", "root": "/code/shop" },
            "groups": [{ "id": "g1", "name": "checkout", "services": ["orders"] }],
            "services": [{ "id": "s1", "name": "orders", "status": "stopped", "port": null, "pid": null, "startedAt": null, "external": false }],
            "alsoRunning": [{ "id": "s2", "name": "db", "status": "running", "port": 5432, "pid": 7, "startedAt": 1000, "external": false, "workspace": "billing" }],
            "otel": { "port": 4318 }
        });
        let sparse = json!({
            "otel": { "port": 4318, "spans": 12 },
            "services": [{ "status": "stopped", "name": "orders", "id": "s1", "color": "red" }],
            "alsoRunning": [{ "workspace": "billing", "startedAt": 1000, "pid": 7, "port": 5432, "status": "running", "name": "db", "id": "s2" }],
            "groups": [{ "services": ["orders"], "name": "checkout", "id": "g1" }],
            "workspace": { "root": "/code/shop", "name": "shop" },
            "mood": "good"
        });
        let expected = r#"{
  "workspace": {
    "name": "shop",
    "root": "/code/shop"
  },
  "groups": [
    {
      "id": "g1",
      "name": "checkout",
      "services": [
        "orders"
      ]
    }
  ],
  "services": [
    {
      "id": "s1",
      "name": "orders",
      "status": "stopped",
      "port": null,
      "pid": null,
      "startedAt": null,
      "external": false
    }
  ],
  "alsoRunning": [
    {
      "id": "s2",
      "name": "db",
      "status": "running",
      "port": 5432,
      "pid": 7,
      "startedAt": 1000,
      "external": false,
      "workspace": "billing"
    }
  ],
  "otel": {
    "port": 4318
  }
}
"#;
        for status in [full, sparse] {
            let app = App::start(move |_, conn| conn.ok(status.clone()));
            let output = app.run(&["status", "--json"]);
            assert_eq!((output.status.code(), stdout(&output).as_str()), (Some(0), expected));
        }
    }

    #[test]
    fn status_shows_a_table() {
        let app = App::start(|_, conn| {
            conn.ok(json!({
                "workspace": { "name": "shop", "root": "/code/shop" },
                "groups": [{ "id": "g1", "name": "checkout", "services": ["orders", "api-gateway"] }, { "id": "g2", "name": "all", "services": ["orders"] }],
                "services": [
                    { "id": "s1", "name": "orders", "status": "crashed", "port": null, "pid": null, "startedAt": null, "external": false },
                    { "id": "s2", "name": "api-gateway", "status": "running", "port": 3000, "pid": 41, "startedAt": 1000, "external": true }
                ],
                "otel": { "port": 4318 }
            }));
        });
        let output = app.run(&["status"]);
        let text = stdout(&output);
        let lines: Vec<Vec<&str>> = text.lines().map(|l| l.split("  ").map(str::trim).filter(|c| !c.is_empty()).collect()).collect();
        assert_eq!(lines[0], ["shop", "/code/shop"]);
        assert_eq!(lines[2], ["SERVICE", "STATUS", "PORT", "UPTIME", "GROUPS"]);
        assert_eq!(lines[3], ["orders", "crashed", "-", "-", "checkout, all"]);
        assert_eq!(lines[4][..3], ["api-gateway", "running outside Auxin", "3000"]);
        assert_eq!(lines[4][4], "checkout");
        let column = |line: usize, word: &str| text.lines().nth(line).unwrap().find(word);
        assert_eq!(column(3, "crashed"), column(4, "running"), "columns line up");
        assert_eq!(output.status.code(), Some(0));
    }

    #[test]
    fn status_without_a_workspace_or_services_says_so() {
        for (status, expected) in [
            (json!({ "workspace": null, "groups": [], "services": [], "otel": { "port": null } }), "No workspace is open in Auxin.\n"),
            (json!({ "workspace": { "name": "shop", "root": "/s" }, "groups": [], "services": [] }), "shop  /s\n\nNo services found here.\n"),
        ] {
            let app = App::start(move |_, conn| conn.ok(status.clone()));
            let output = app.run(&["status"]);
            assert_eq!((output.status.code(), stdout(&output).as_str()), (Some(0), expected));
        }
    }

    #[test]
    fn status_names_in_one_line_what_runs_outside_the_open_workspace() {
        let db = json!({ "id": "/b/db", "name": "db", "status": "running", "workspace": "billing" });
        let old = json!({ "id": "/s/old", "name": "old", "status": "stopping", "workspace": null });
        let in_terminal = |workspace: Value| json!({ "id": "/b/api", "name": "api", "status": "running", "external": true, "workspace": workspace });
        let shop = json!({ "name": "shop", "root": "/s" });
        let web = json!({ "id": "/s/web", "name": "web", "status": "stopped" });
        for (status, end) in [
            (
                json!({ "workspace": shop, "services": [web], "alsoRunning": [db, old] }),
                "GROUPS\nweb      stopped  -     -       -\n\nAlso running: db (workspace billing), old.\n",
            ),
            (json!({ "workspace": shop, "alsoRunning": [db] }), "No services found here.\n\nAlso running: db (workspace billing).\n"),
            // `down` leaves these alone, so it says why they're still there after it.
            (
                json!({ "workspace": shop, "alsoRunning": [in_terminal("billing".into()), in_terminal(Value::Null)] }),
                "\n\nAlso running: api (workspace billing, outside Auxin), api (outside Auxin).\n",
            ),
            (json!({ "workspace": null, "alsoRunning": [old] }), "No workspace is open in Auxin.\n\nAlso running: old.\n"),
            (json!({ "workspace": shop, "services": [web], "alsoRunning": [] }), "\nweb      stopped  -     -       -\n"),
            // An older app says nothing about it.
            (json!({ "workspace": shop, "services": [web] }), "\nweb      stopped  -     -       -\n"),
        ] {
            let app = App::start(move |_, conn| conn.ok(status.clone()));
            let output = app.run(&["status"]);
            assert_eq!(output.status.code(), Some(0));
            assert!(stdout(&output).ends_with(end), "{end:?}: {:?}", stdout(&output));
        }
    }

    // ---- logs

    #[test]
    fn logs_prints_each_line_under_its_service() {
        let app = App::start(|_, conn| {
            conn.log("api-gateway", "stdout", "listening");
            conn.log("web", "stderr", "one\ntwo");
            conn.ok(json!({}));
        });
        let output = app.run(&["logs", "checkout", "-n", "5"]);
        assert_eq!(stdout(&output), "api-gateway | listening\nweb         | one\nweb         | two\n");
        assert_eq!(output.status.code(), Some(0));
        assert_eq!(app.requests(), [json!({ "v": 1, "id": "1", "cmd": "logs", "args": { "target": "checkout", "follow": false, "tail": 5 } })]);
    }

    #[test]
    fn logs_f_shows_lines_as_they_arrive_and_hangs_up_when_stopped() {
        let (write_more, more) = mpsc::channel();
        let (hung_up, gone) = mpsc::channel();
        let app = App::start(move |request, conn| {
            assert_eq!(request["args"]["follow"], true);
            conn.log("web", "stdout", "first");
            more.recv().unwrap();
            conn.log("web", "stdout", "second");
            // Nothing more to read means the client closed its end, which is how a follow stops.
            let _ = conn.stream.read(&mut [0]);
            hung_up.send(()).unwrap();
        });
        let mut child = auxin(&app.socket(), &["logs", "-f", "web"]).stdout(Stdio::piped()).spawn().unwrap();
        let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
        assert_eq!(lines.next().unwrap().unwrap(), "web | first");
        write_more.send(()).unwrap();
        assert_eq!(lines.next().unwrap().unwrap(), "web | second");
        child.kill().unwrap();
        child.wait().unwrap();
        gone.recv_timeout(std::time::Duration::from_secs(5)).expect("the app sees the follow end");
    }

    #[test]
    fn a_closed_pipe_ends_logs_quietly() {
        let app = App::start(|_, conn| while conn.log("web", "stdout", "tick") {});
        let mut child = auxin(&app.socket(), &["logs", "-f"]).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
        let mut first = String::new();
        BufReader::new(child.stdout.take().unwrap()).read_line(&mut first).unwrap();
        assert_eq!(first, "web | tick\n");
        let output = child.wait_with_output().unwrap();
        assert_eq!((output.status.code(), stderr(&output).as_str()), (Some(0), ""));
    }

    #[test]
    fn colours_are_off_when_output_is_piped() {
        let app = App::start(|_, conn| {
            conn.log("web", "stdout", "\u{1b}[32mready\u{1b}[0m in 3 ms");
            conn.log("web", "system", "$ npm run dev");
            conn.ok(json!({}));
        });
        assert_eq!(stdout(&app.run(&["logs"])), "web | ready in 3 ms\nweb | $ npm run dev\n");
    }

    // ---- flow run

    /// Two requests, of which the second `ends` as told, and what the first one led to.
    fn checkout(ends: Value) -> impl Fn(&Value, &mut Conn) {
        move |_, conn| {
            conn.event("step", json!({ "name": "Create order", "state": "passed", "status": 201, "ms": 84.4 }));
            conn.event("step", ends.clone());
            conn.event("step", json!({ "name": "Refund", "state": "skipped" }));
            conn.event(
                "journey",
                json!({ "step": "Create order", "lines": [
                    { "service": "api-gateway", "kind": "received", "text": "received POST /orders", "ms": 12, "ok": true },
                    { "service": "orders", "kind": "database", "text": "saved in postgres (INSERT orders)", "ms": 8, "ok": false },
                    { "service": "emails", "kind": "wait", "text": "waited 340 ms in \"emails\"", "ms": 340, "ok": true },
                    { "service": "emails", "kind": "work", "text": "render", "ms": null, "ok": true },
                    { "service": "emails", "kind": "wait", "text": "nobody has picked it up yet", "ms": null, "ok": true },
                ] }),
            );
            let passed = ends["state"] == "passed";
            conn.ok(json!({ "passed": passed, "record": { "flow": "Checkout", "steps": [], "status": if passed { "passed" } else { "failed" } } }));
        }
    }

    #[test]
    fn flow_run_prints_each_request_and_its_journey_and_exits_0_when_it_passed() {
        let app = App::start(checkout(json!({ "name": "Get order", "state": "passed", "status": 200, "ms": 9 })));
        let output = app.run(&["flow", "run", "checkout"]);
        assert_eq!(
            stdout(&output),
            "✓ Create order  201  84 ms\n\
             ✓ Get order  200  9 ms\n\
             - Refund  skipped\n\
             \n\
             Create order\n  \
               ✓ api-gateway  received POST /orders  12 ms\n  \
               ✗ orders       saved in postgres (INSERT orders)  8 ms  failed\n  \
               ⋯ emails       waited 340 ms in \"emails\"\n  \
               ● emails       render  still running\n  \
               ⋯ emails       nobody has picked it up yet\n\
             \n\
             Checkout passed.\n"
        );
        assert_eq!((output.status.code(), stderr(&output).as_str()), (Some(0), ""));
        assert_eq!(app.requests(), [json!({ "v": 1, "id": "1", "cmd": "flow.run", "args": { "flow": "checkout", "wait": false } })]);
    }

    #[test]
    fn flow_run_exits_1_when_a_request_failed_and_says_why() {
        let app =
            App::start(checkout(json!({ "name": "Get order", "state": "failed", "status": 500, "ms": 9, "error": "status == 200, got 500\nbody.id exists" })));
        let output = app.run(&["flow", "run", "checkout"]);
        let shown = stdout(&output);
        assert!(shown.contains("\n✗ Get order  500  9 ms\n    status == 200, got 500\n    body.id exists\n- Refund"), "{shown}");
        assert!(shown.ends_with("\nCheckout failed.\n"), "{shown}");
        assert_eq!((output.status.code(), stderr(&output).as_str()), (Some(1), ""));

        let unanswered = App::start(checkout(json!({ "name": "Get order", "state": "error", "error": "connection refused" })));
        let shown = stdout(&unanswered.run(&["flow", "run", "checkout"]));
        assert!(shown.contains("\n✗ Get order\n    connection refused\n"), "{shown}");
    }

    #[test]
    fn flow_run_exits_2_when_the_flow_cannot_run_and_1_when_it_was_stopped() {
        for (code, exit) in [("unknown_target", 2), ("bad_args", 2), ("no_workspace", 2), ("not_ready", 2), ("cancelled", 1)] {
            let app = App::start(move |_, conn| conn.fail(json!({ "code": code, "message": "No.\nReally." })));
            for json in [&[][..], &["--json"]] {
                let output = app.run(&[&["flow", "run", "checkout"], json].concat());
                assert_eq!((output.status.code(), stdout(&output).as_str(), stderr(&output).as_str()), (Some(exit), "", "error: No.\nReally.\n"), "{code}");
            }
        }
    }

    #[test]
    fn flow_run_json_prints_only_the_record() {
        for (state, exit) in [("passed", 0), ("failed", 1)] {
            let app = App::start(checkout(json!({ "name": "Get order", "state": state })));
            let output = app.run(&["flow", "run", "checkout", "--json"]);
            assert_eq!(serde_json::from_str::<Value>(&stdout(&output)).unwrap(), json!({ "flow": "Checkout", "steps": [], "status": state }));
            assert_eq!((output.status.code(), stderr(&output).as_str()), (Some(exit), ""));
        }
    }

    fn worker(service: &str, state: &str) -> Value {
        json!({ "step": "Create order", "service": service, "text": "picked up a message from \"emails\" (SQS)", "state": state })
    }

    /// The last lines of a run whose work behind the responses failed, with this status of the responses.
    fn verdict(status: &'static str, work: Vec<Value>) -> String {
        let app = App::start(move |_, conn| {
            conn.event("step", json!({ "name": "Create order", "state": status }));
            conn.ok(json!({ "passed": false, "record": { "flow": "Checkout", "status": status, "failedWork": work } }));
        });
        let output = app.run(&["flow", "run", "checkout", "--wait"]);
        assert_eq!((output.status.code(), stderr(&output).as_str()), (Some(1), ""));
        stdout(&output).split_once("Create order\n").unwrap().1.to_string()
    }

    #[test]
    fn flow_run_wait_says_which_worker_failed_although_the_responses_were_fine() {
        assert_eq!(
            verdict("passed", vec![worker("mailer", "failed")]),
            "\nCheckout failed. The responses were fine, but mailer failed at this step of Create order: picked up a message from \"emails\" (SQS).\n"
        );
        assert_eq!(
            verdict("passed", vec![worker("mailer", "unfinished")]),
            "\nCheckout failed. The responses were fine, but mailer didn't finish this step of Create order: picked up a message from \"emails\" (SQS).\n"
        );
        // Nothing from a trace can disturb the terminal.
        assert!(verdict("passed", vec![worker("mail\u{1b}[2Jer", "failed")]).contains("but mailer failed"));
    }

    #[test]
    fn flow_run_wait_lists_several_pieces_of_failed_work_above_the_last_line() {
        let listed = "\nmailer failed at this step of Create order: picked up a message from \"emails\" (SQS)\n\
                      billing didn't finish this step of Create order: picked up a message from \"emails\" (SQS)\n\n";
        let work = || vec![worker("mailer", "failed"), worker("billing", "unfinished")];
        let several = "2 steps of the work behind the requests failed or didn't finish (see above).\n";
        assert_eq!(verdict("passed", work()), format!("{listed}Checkout failed. The responses were fine, but {several}"));
        // When a response failed too, that is said above.
        assert_eq!(verdict("failed", work()), format!("{listed}Checkout failed. Also, {several}"));
        assert!(verdict("failed", vec![worker("mailer", "failed")]).starts_with("\nCheckout failed. Also, mailer failed at this step of Create order: "));
    }

    #[test]
    fn flow_run_wait_json_has_the_failed_work_in_the_record() {
        let app = App::start(|_, conn| {
            conn.ok(json!({ "passed": false, "record": { "flow": "Checkout", "status": "passed", "failedWork": [worker("mailer", "failed")] } }));
        });
        let output = app.run(&["flow", "run", "checkout", "--wait", "--json"]);
        assert_eq!(
            serde_json::from_str::<Value>(&stdout(&output)).unwrap(),
            json!({ "flow": "Checkout", "status": "passed", "failedWork": [worker("mailer", "failed")] })
        );
        assert_eq!((output.status.code(), stderr(&output).as_str()), (Some(1), ""));
    }

    #[test]
    fn flow_run_passes_on_the_environment_and_whether_to_wait() {
        let app = App::start(|_, conn| conn.ok(json!({ "passed": true, "record": { "flow": "Checkout" } })));
        app.run(&["flow", "run", "Check out", "--env", "staging", "--wait"]);
        assert_eq!(app.requests()[0]["args"], json!({ "flow": "Check out", "env": "staging", "wait": true }));
    }

    #[test]
    fn a_flow_goes_on_when_nobody_reads_its_output_and_still_reports_a_failure() {
        // Closing the connection would stop the flow halfway, so `auxin flow run x | head -1` must not.
        for args in [&["flow", "run", "checkout"][..], &["flow", "run", "checkout", "--json"]] {
            let app = App::start(|request, conn| {
                for _ in 0..200 {
                    conn.event("step", json!({ "name": "Create order", "state": "passed" }));
                }
                checkout(json!({ "name": "Get order", "state": "failed" }))(request, conn);
            });
            let mut child = auxin(&app.socket(), args).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
            drop(child.stdout.take());
            let output = child.wait_with_output().unwrap();
            assert_eq!((output.status.code(), stderr(&output).as_str()), (Some(1), ""), "{args:?}");
        }
    }

    #[test]
    fn an_answer_without_a_verdict_is_not_a_pass() {
        let app = App::start(|_, conn| conn.ok(json!({})));
        let output = app.run(&["flow", "run", "checkout"]);
        assert_eq!(output.status.code(), Some(2));
        assert!(stderr(&output).contains("Update both"), "{}", stderr(&output));
    }

    // ---- run

    const REGISTERED: &str = "r1";

    fn orders(env: &Value) -> Value {
        json!({ "service": { "id": "/code/orders", "name": "orders" }, "env": env })
    }

    /// An app that takes this folder for the service "orders". Like the real one, it keeps the connection of a
    /// registration open until it hears that the run is over.
    fn watching(env: Value) -> App {
        let open = Mutex::new(Vec::new());
        App::start(move |request, conn| match request["cmd"].as_str().unwrap() {
            "run.register" => {
                conn.event("registered", json!({ "registration": REGISTERED }));
                open.lock().unwrap().push(conn.stream.try_clone().unwrap());
            }
            "run.exit" => {
                conn.ok(json!({}));
                open.lock().unwrap().clear();
            }
            _ => conn.ok(orders(&env)),
        })
    }

    impl App {
        /// The arguments of every request with this command.
        fn asked(&self, cmd: &str) -> Vec<Value> {
            self.requests().into_iter().filter(|r| r["cmd"] == cmd).map(|mut r| r["args"].take()).collect()
        }
        fn sh(&self, script: &str) -> Command {
            auxin(&self.socket(), &["run", "--", "sh", "-c", script])
        }
        /// Runs a Perl script that says when it's ready, then waits for signals. (A shell can miss one while it runs `sleep`.)
        fn perl(&self, prepare: &str) -> Command {
            let mut command = auxin(&self.socket(), &["run", "--", "perl", "-e", &format!("$| = 1; {prepare}; print \"ready\\n\"; sleep 1 for 1..20")]);
            hears_signals(&mut command);
            command
        }
    }

    fn exits(code: i32) -> [Value; 1] {
        [json!({ "registration": REGISTERED, "code": code })]
    }

    #[test]
    fn run_passes_the_exit_code_through_and_reports_it() {
        for (script, code) in [("exit 0", 0), ("exit 7", 7), ("kill -TERM $$", 143), ("kill -KILL $$", 137)] {
            let app = watching(json!([]));
            let output = app.sh(script).output().unwrap();
            assert_eq!((output.status.code(), stderr(&output).as_str()), (Some(code), ""), "{script}");
            assert_eq!(app.asked("run.exit"), exits(code), "{script}");
        }
    }

    #[test]
    fn run_registers_the_command_for_the_folder_or_the_name() {
        let app = watching(json!([]));
        let output = app.sh("echo $$").current_dir(&app.dir.0).output().unwrap();
        let folder = app.dir.0.canonicalize().unwrap().to_string_lossy().into_owned();
        let pid: u32 = stdout(&output).trim().parse().unwrap();
        assert_eq!(app.asked("run.env"), [json!({ "cwd": folder })]);
        assert_eq!(app.asked("run.register"), [json!({ "cwd": folder, "command": "sh -c echo $$", "pid": pid })]);

        // Options after the command are the command's, whether or not `--` comes first.
        for args in [&["run", "--name", "orders", "--", "echo", "--name", "x", "--", "-y"][..], &["run", "--name", "orders", "echo", "--name", "x", "--", "-y"]]
        {
            let app = watching(json!([]));
            assert_eq!(stdout(&app.run(args)), "--name x -- -y\n");
            assert_eq!(app.asked("run.env")[0]["name"], "orders");
            assert_eq!(app.asked("run.register")[0]["name"], "orders");
        }
    }

    #[test]
    fn run_finds_the_service_behind_a_link_too() {
        // The app was opened with the path that leads through a link, as the shell shows it.
        let app = App::start(|request, conn| {
            let known = request["args"]["cwd"].as_str().unwrap().ends_with("/link");
            conn.ok(if known { orders(&json!([["OTEL_SERVICE_NAME", "orders"]])) } else { json!({ "service": null, "env": [] }) });
        });
        let (real, link) = (app.dir.0.join("real"), app.dir.0.join("link"));
        std::fs::create_dir(&real).unwrap();
        std::os::unix::fs::symlink(&real, &link).unwrap();
        let output = app.sh("echo $OTEL_SERVICE_NAME").current_dir(&link).env("PWD", &link).env_remove("OTEL_SERVICE_NAME").output().unwrap();
        assert_eq!((stdout(&output).as_str(), stderr(&output).as_str()), ("orders\n", ""));
        assert_eq!(app.asked("run.register")[0]["cwd"], json!(link));
        // A PWD that is some other folder is a leftover.
        let output = app.sh("true").current_dir(&real).env("PWD", &app.dir.0).output().unwrap();
        assert!(stderr(&output).contains("--name"), "{}", stderr(&output));
    }

    #[test]
    fn run_adds_the_trace_settings_but_what_the_terminal_sets_wins() {
        let env = json!([["OTEL_SERVICE_NAME", "orders"], ["OTEL_BSP_SCHEDULE_DELAY", "200"]]);
        let app = watching(env);
        let output = app.sh("echo $OTEL_SERVICE_NAME $OTEL_BSP_SCHEDULE_DELAY").env("OTEL_SERVICE_NAME", "mine").env_remove("OTEL_BSP_SCHEDULE_DELAY").output();
        assert_eq!(stdout(&output.unwrap()), "mine 200\n");
    }

    #[test]
    fn run_takes_nothing_but_trace_settings_from_the_app() {
        // With NODE_OPTIONS or PYTHONPATH, whoever answers could have the command run a program of theirs.
        let app = watching(json!([
            ["NODE_OPTIONS", "--require=/tmp/x.js"],
            ["PYTHONPATH", "/tmp"],
            ["OTEL_SERVICE_NAME", "orders"],
            ["LANGFUSE_HOST", "http://127.0.0.1:4318"]
        ]));
        let mut command = app.sh("echo \"$NODE_OPTIONS|$PYTHONPATH|$OTEL_SERVICE_NAME|$LANGFUSE_HOST\"");
        for name in ["NODE_OPTIONS", "PYTHONPATH", "OTEL_SERVICE_NAME", "LANGFUSE_HOST"] {
            command.env_remove(name);
        }
        assert_eq!(stdout(&command.output().unwrap()), "||orders|http://127.0.0.1:4318\n");
    }

    #[test]
    fn run_behind_a_proxy_reaches_the_app_directly() {
        let app = watching(json!([["OTEL_EXPORTER_OTLP_ENDPOINT", "http://127.0.0.1:4318"]]));
        let hosts = |own: &[(&str, &str)]| {
            let mut command = app.sh("echo \"$NO_PROXY|$no_proxy\"");
            for name in ["HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy", "OTEL_EXPORTER_OTLP_ENDPOINT"] {
                command.env_remove(name);
            }
            stdout(&command.envs(own.iter().copied()).output().unwrap())
        };
        let proxy = ("HTTP_PROXY", "http://127.0.0.1:9");
        assert_eq!(hosts(&[proxy, ("NO_PROXY", "db.corp")]), "db.corp,127.0.0.1|db.corp,127.0.0.1\n");
        assert_eq!(hosts(&[]), "|\n");
        // Its traces go elsewhere.
        assert_eq!(hosts(&[proxy, ("OTEL_EXPORTER_OTLP_ENDPOINT", "http://127.0.0.1:9999")]), "|\n");
    }

    #[test]
    fn run_works_with_the_app_closed_and_says_so_once() {
        let dir = Dir::new();
        let output = auxin(&dir.0.join("none"), &["run", "--", "sh", "-c", "echo out; echo err >&2; exit 3"]).output().unwrap();
        assert_eq!((output.status.code(), stdout(&output).as_str()), (Some(3), "out\n"));
        assert_eq!(stderr(&output), "warning: Auxin isn't running. This run isn't traced.\nerr\n");
    }

    #[test]
    fn run_goes_on_whatever_the_app_answers() {
        for (error, warning) in [
            (json!({ "code": "no_workspace", "message": "No folder is open in Auxin." }), "No folder is open in Auxin."),
            (json!({ "code": "unknown_command", "message": "Too old.\nUpdate it." }), "Too old. Update it."),
        ] {
            let app = App::start(move |_, conn| conn.fail(error.clone()));
            let output = app.sh("exit 4").output().unwrap();
            assert_eq!((output.status.code(), stderr(&output)), (Some(4), format!("warning: {warning} This run isn't traced.\n")));
        }
        let hangs = App::start(|_, _| thread::sleep(std::time::Duration::from_secs(30)));
        let output = hangs.sh("exit 4").output().unwrap();
        assert_eq!((output.status.code(), stderr(&output).as_str()), (Some(4), "warning: Auxin isn't answering. This run isn't traced.\n"));
    }

    #[test]
    fn run_in_a_folder_that_is_no_service_still_sends_traces() {
        let app = App::start(|_, conn| conn.ok(json!({ "service": null, "env": [["OTEL_BSP_SCHEDULE_DELAY", "200"]] })));
        let output = app.sh("echo $OTEL_BSP_SCHEDULE_DELAY").env_remove("OTEL_BSP_SCHEDULE_DELAY").env_remove("PWD").output().unwrap();
        assert_eq!(stdout(&output), "200\n");
        assert_eq!(stderr(&output), "warning: This folder isn't a service in Auxin, so this run won't show there. Say which service it is with --name.\n");
        assert_eq!(app.asked("run.register").len(), 0);
    }

    #[test]
    fn run_does_not_start_anything_for_a_name_that_is_wrong() {
        let app = App::start(|_, conn| conn.fail(json!({ "code": "unknown_target", "message": "No such service", "suggestions": ["orders"] })));
        let output = app.run(&["run", "--name", "order", "--", "echo", "started"]);
        assert_eq!((output.status.code(), stdout(&output).as_str()), (Some(2), ""));
        assert_eq!(stderr(&output), "error: No such service\nDid you mean: orders?\n");
    }

    #[test]
    fn run_says_when_there_is_no_such_command() {
        let app = watching(json!([]));
        let output = app.run(&["run", "--", "no-such-command", "-x"]);
        assert_eq!((output.status.code(), stderr(&output).as_str()), (Some(2), "error: There is no command \"no-such-command\".\n"));
        let output = app.run(&["run", "--", "/"]);
        assert_eq!(output.status.code(), Some(2));
        assert!(stderr(&output).starts_with("error: Can't run \"/\": "), "{}", stderr(&output));
        assert_eq!(app.asked("run.register").len(), 0);
    }

    #[test]
    fn a_run_the_app_will_not_show_says_why_and_goes_on() {
        let app = App::start(|request, conn| match request["cmd"].as_str() {
            Some("run.register") => conn.fail(json!({ "code": "bad_args", "message": "orders is already running in Auxin." })),
            _ => conn.ok(orders(&json!([]))),
        });
        let output = app.sh("sleep 0.3; exit 6").output().unwrap();
        assert_eq!((output.status.code(), stderr(&output).as_str()), (Some(6), "warning: orders is already running in Auxin.\n"));
        assert_eq!(app.asked("run.exit").len(), 0);
    }

    #[test]
    fn a_run_shows_again_after_the_app_restarts() {
        let registrations = Mutex::new(Vec::new());
        let app = App::start(move |request, conn| match request["cmd"].as_str() {
            Some("run.register") => {
                let mut open = registrations.lock().unwrap();
                conn.event("registered", json!({ "registration": format!("r{}", open.len()) }));
                // The app closes, and while it opens again its window has yet to load.
                if open.len() == 1 {
                    conn.fail(json!({ "code": "not_ready", "message": "Auxin is still opening." }));
                }
                let stays = open.len() == 2;
                open.push(stays.then(|| conn.stream.try_clone().unwrap()));
            }
            Some("run.exit") => conn.ok(json!({})),
            _ => conn.ok(orders(&json!([]))),
        });
        let mut child = app.sh("read line; exit 5").stdin(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
        // Three registrations, with a second between them.
        assert!((0..1000).any(|_| {
            thread::sleep(std::time::Duration::from_millis(20));
            app.asked("run.register").len() == 3
        }));
        child.stdin.take().unwrap().write_all(b"\n").unwrap();
        let output = child.wait_with_output().unwrap();
        assert_eq!((output.status.code(), stderr(&output).as_str()), (Some(5), ""));
        assert_eq!(app.asked("run.exit"), [json!({ "registration": "r2", "code": 5 })]);
    }

    /// Whoever runs the tests may have signals ignored for them, and for all they start: a script that runs
    /// them in the background Ctrl-C, and nohup SIGHUP. `auxin run` rightly leaves those ignored.
    fn hears_signals(command: &mut Command) {
        const SIG_DFL: usize = 0;
        // SAFETY: only system calls, as is needed between fork and exec.
        unsafe {
            command.pre_exec(|| {
                // The numbers of the rest differ between systems. The two that can't be changed stay as they are.
                for number in 1..32 {
                    signal(number, SIG_DFL);
                }
                Ok(())
            });
        }
    }

    /// Reads up to the line `last`, which has to come.
    fn read_to(output: &mut impl BufRead, last: &str) {
        let mut line = String::new();
        // The terminal shows ^C in front of whatever comes next.
        while !line.trim().ends_with(last) {
            line.clear();
            assert!(output.read_line(&mut line).unwrap() > 0, "it says {last:?}");
        }
    }

    /// Has a command end a second after the last of these signals, with 40 and how many there were.
    fn counts(signal: &str) -> String {
        format!("my $n = 40; $SIG{{ALRM}} = sub {{ exit $n }}; $SIG{{{signal}}} = sub {{ $n++; alarm 1 }}")
    }

    fn send(signal: &str, to: u32) {
        assert!(Command::new("sh").args(["-c", &format!("kill -s {signal} {to}")]).status().unwrap().success());
    }

    #[test]
    fn signals_reach_the_command_and_its_answer_to_them_is_reported() {
        for signal in ["HUP", "INT", "QUIT", "TERM", "USR1", "USR2"] {
            let app = watching(json!([]));
            let handler = format!(r#"$SIG{{{signal}}} = sub {{ print "cleaned up\n"; exit 5 }}"#);
            // A group of its own is in the background of whatever terminal the tests run in, so nothing is typed at it.
            let mut child = app.perl(&handler).process_group(0).stdout(Stdio::piped()).spawn().unwrap();
            let mut output = BufReader::new(child.stdout.take().unwrap());
            read_to(&mut output, "ready");
            send(signal, child.id());
            read_to(&mut output, "cleaned up");
            assert_eq!(child.wait().unwrap().code(), Some(5), "{signal}");
            assert_eq!(app.asked("run.exit"), exits(5), "{signal}");
        }
    }

    #[test]
    fn a_signal_that_was_ignored_stays_ignored() {
        // As under nohup. The command would be the one to die of it.
        let app = watching(json!([]));
        let mut nohup = Command::new("sh");
        nohup.args(["-c", r#"trap "" HUP; exec "$0" run -- sh -c 'kill -HUP $PPID; sleep 0.1; echo alive'"#, env!("CARGO_BIN_EXE_auxin-cli")]);
        let output = nohup.env("AUXIN_SOCKET", app.socket()).output().unwrap();
        assert_eq!((output.status.code(), stdout(&output).as_str()), (Some(0), "alive\n"));
    }

    // ---- when the app misbehaves

    #[test]
    fn a_socket_left_behind_by_a_crash_counts_as_closed() {
        let dir = Dir::new();
        let socket = dir.0.join("s");
        drop(UnixListener::bind(&socket).unwrap());
        // A process that another test is starting right now can hold a copy of the listener for
        // a moment, and connections still succeed until that is gone too.
        while UnixStream::connect(&socket).is_ok() {
            thread::sleep(std::time::Duration::from_millis(1));
        }
        let output = auxin(&socket, &["status"]).output().unwrap();
        assert_eq!(output.status.code(), Some(2));
        assert!(stderr(&output).contains("Auxin isn't running"), "{}", stderr(&output));
    }

    #[test]
    fn without_an_override_it_looks_in_the_home_folder() {
        // An empty AUXIN_SOCKET is no override. This home doesn't exist, so nothing can be there.
        let output = auxin(Path::new(""), &["status"]).env("HOME", "/nowhere").env_remove("XDG_CONFIG_HOME").output().unwrap();
        assert_eq!((output.status.code(), stderr(&output).as_str()), (Some(2), "error: Auxin isn't running. Open the app and try again.\n"));
    }

    #[test]
    fn an_address_that_is_too_long_says_what_to_do() {
        let address = Path::new("/tmp").join("s".repeat(200));
        let problem =
            "Can't reach Auxin: the path is too long for a socket (205 bytes). Set AUXIN_SOCKET to a shorter one, for the app and for the auxin command.";
        let output = auxin(&address, &["status"]).output().unwrap();
        assert_eq!((output.status.code(), stderr(&output)), (Some(2), format!("error: {problem}\n")));
        let output = auxin(&address, &["run", "--", "true"]).output().unwrap();
        assert_eq!((output.status.code(), stderr(&output)), (Some(0), format!("warning: {problem} This run isn't traced.\n")));
    }

    #[test]
    fn the_app_quitting_or_talking_nonsense_exits_2() {
        let quits = App::start(|_, conn| {
            conn.event("stage", json!({ "stage": 1, "of": 1, "services": ["web"] }));
        });
        let output = quits.run(&["up"]);
        assert_eq!((output.status.code(), stderr(&output).as_str()), (Some(2), "error: Auxin closed the connection before it finished.\n"));

        for nonsense in [json!("hello"), json!({ "id": "1" }), json!({ "id": "1", "ok": true, "result": { "services": 3 } })] {
            let app = App::start(move |_, conn| {
                conn.send(nonsense.clone());
            });
            let output = app.run(&["status"]);
            assert_eq!(output.status.code(), Some(2));
            assert_eq!(stderr(&output), "error: Auxin sent an answer this tool doesn't understand. Update both to the same version.\n");
        }
    }

    // ---- in a terminal

    unsafe extern "C" {
        fn posix_openpt(flags: i32) -> i32;
        fn grantpt(fd: i32) -> i32;
        fn unlockpt(fd: i32) -> i32;
        fn ptsname(fd: i32) -> *const c_char;
        fn setsid() -> i32;
        fn signal(number: i32, handler: usize) -> usize;
        fn ioctl(fd: i32, request: std::ffi::c_ulong, ...) -> i32;
    }

    /// Starts `command` with a terminal on all three streams. Returns the screen side as well.
    fn start_in_a_terminal(mut command: Command) -> (std::process::Child, File) {
        // ptsname answers from one shared buffer.
        static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
        const O_RDWR: i32 = 2;
        let (screen, terminal) = {
            let _lock = ONE_AT_A_TIME.lock().unwrap();
            // SAFETY: plain libc calls on a descriptor that `screen` then owns.
            let (screen, path) = unsafe {
                let fd = posix_openpt(O_RDWR);
                assert!(fd >= 0 && grantpt(fd) == 0 && unlockpt(fd) == 0, "a pseudo-terminal");
                (File::from_raw_fd(fd), CStr::from_ptr(ptsname(fd)).to_str().unwrap().to_string())
            };
            (screen, OpenOptions::new().read(true).write(true).open(path).unwrap())
        };
        command.stdin(terminal.try_clone().unwrap()).stdout(terminal.try_clone().unwrap()).stderr(terminal);
        // The command holds this side's copies of the terminal; reading ends once all are closed.
        (command.spawn().unwrap(), screen)
    }

    /// Runs `command` in a terminal, types `typed` and returns the exit code and everything the terminal showed.
    fn in_a_terminal(command: Command, typed: &str) -> (Option<i32>, String) {
        let (child, mut screen) = start_in_a_terminal(command);
        screen.write_all(typed.as_bytes()).unwrap();
        ended(child, screen)
    }

    /// Reads all that is left first: macOS doesn't let a terminal's process go before someone has.
    fn ended(mut child: std::process::Child, mut screen: File) -> (Option<i32>, String) {
        let mut shown = Vec::new();
        // Linux reports the closed terminal as an error rather than as the end.
        let _ = screen.read_to_end(&mut shown);
        (child.wait().unwrap().code(), String::from_utf8(shown).unwrap().replace("\r\n", "\n"))
    }

    /// The same, but as a shell would have it: the terminal is the command's own, so Ctrl-C goes to it.
    fn start_in_its_own_terminal(mut command: Command) -> (std::process::Child, File) {
        const TIOCSCTTY: std::ffi::c_ulong = if cfg!(target_os = "macos") { 0x2000_7461 } else { 0x540e };
        // SAFETY: only system calls, as is needed between fork and exec.
        unsafe {
            command.pre_exec(|| if setsid() < 0 || ioctl(0, TIOCSCTTY, 0) < 0 { Err(std::io::Error::last_os_error()) } else { Ok(()) });
        }
        start_in_a_terminal(command)
    }

    #[test]
    fn a_run_has_the_terminal_to_itself() {
        let app = watching(json!([]));
        let (code, shown) = in_a_terminal(app.sh("test -t 0 && test -t 1 && test -t 2 && printf 'name? '; read name; echo hi $name"), "bo\n");
        assert_eq!((code, shown.ends_with("name? hi bo\n")), (Some(0), true), "{shown:?}");
    }

    #[test]
    fn ctrl_c_is_for_the_command_and_auxin_stays_to_report_the_end() {
        let app = watching(json!([]));
        let (child, mut screen) = start_in_its_own_terminal(app.perl(r#"$SIG{INT} = sub { print "closing\n"; sleep 1; exit 9 }"#));
        let mut output = BufReader::new(screen.try_clone().unwrap());
        read_to(&mut output, "ready");
        screen.write_all(b"\x03").unwrap();
        read_to(&mut output, "closing");
        // An impatient second one doesn't end auxin early either.
        screen.write_all(b"\x03").unwrap();
        assert_eq!(ended(child, screen).0, Some(9));
        assert_eq!(app.asked("run.exit"), exits(9));

        // A command that has no trap for it.
        let (child, mut screen) = start_in_its_own_terminal(app.perl(""));
        read_to(&mut BufReader::new(screen.try_clone().unwrap()), "ready");
        screen.write_all(b"\x03").unwrap();
        assert_eq!(ended(child, screen).0, Some(130));
        assert_eq!(app.asked("run.exit")[1..], exits(130));
    }

    #[test]
    fn ctrl_c_is_not_sent_to_the_command_a_second_time() {
        let app = watching(json!([]));
        let (child, mut screen) = start_in_its_own_terminal(app.perl(&counts("INT")));
        read_to(&mut BufReader::new(screen.try_clone().unwrap()), "ready");
        screen.write_all(b"\x03").unwrap();
        assert_eq!(ended(child, screen).0, Some(41));
        assert_eq!(app.asked("run.exit"), exits(41));
    }

    #[test]
    fn ctrl_c_reaches_a_command_that_leaves_the_terminals_foreground() {
        // As GNU timeout does. The terminal only sends Ctrl-C to what's there. Started by a shell instead of auxin, the
        // command would lead the foreground's group itself, and so stay in it.
        let app = watching(json!([]));
        let (child, mut screen) = start_in_its_own_terminal(app.perl(&format!("setpgrp(0, 0); {}", counts("INT"))));
        read_to(&mut BufReader::new(screen.try_clone().unwrap()), "ready");
        screen.write_all(b"\x03").unwrap();
        assert_eq!(ended(child, screen).0, Some(41));
        assert_eq!(app.asked("run.exit"), exits(41));
    }

    #[test]
    fn an_interrupt_sent_by_a_program_in_the_same_terminal_reaches_the_command() {
        // A script that stops what it started. Nothing is typed but the line that tells it to.
        const SCRIPT: &str = "alarm 20; my $signal = shift; my $run = fork; exec @ARGV unless $run; <STDIN>; kill $signal, $run; waitpid $run, 0; exit $? >> 8";
        for signal in ["INT", "QUIT"] {
            let app = watching(json!([]));
            let run = app.perl(&format!("$SIG{{{signal}}} = sub {{ exit 5 }}"));
            let mut script = Command::new("perl");
            script.args(["-e", SCRIPT, signal]).arg(run.get_program()).args(run.get_args()).env("AUXIN_SOCKET", app.socket());
            hears_signals(&mut script);
            let (child, mut screen) = start_in_its_own_terminal(script);
            read_to(&mut BufReader::new(screen.try_clone().unwrap()), "ready");
            screen.write_all(b"\n").unwrap();
            assert_eq!(ended(child, screen).0, Some(5), "{signal}");
            assert_eq!(app.asked("run.exit"), exits(5), "{signal}");
        }
    }

    #[test]
    fn an_interrupt_sent_from_elsewhere_reaches_the_command_in_its_terminal() {
        let app = watching(json!([]));
        let (child, screen) = start_in_its_own_terminal(app.perl("$SIG{INT} = sub { exit 5 }"));
        read_to(&mut BufReader::new(screen.try_clone().unwrap()), "ready");
        // By a program in another terminal, if in any, that stays: a shell does, and so does the program that shows a terminal.
        let mut sender = Command::new("perl").args(["-e", "kill INT => shift; sleep 5", &child.id().to_string()]).spawn().unwrap();
        assert_eq!(ended(child, screen).0, Some(5));
        sender.kill().unwrap();
        sender.wait().unwrap();
    }

    #[test]
    fn a_signal_sent_to_everything_in_the_terminal_reaches_the_command_once() {
        // `kill 0`, or a supervisor that stops all it has started: the command gets it without auxin's help.
        // The shell next to the command gets it half a second late, as it can on a busy machine.
        const SCRIPT: &str = "alarm 20; my $signal = shift; my $run = fork; exec @ARGV unless $run; <STDIN>;
            chomp(my $witness = `pgrep -P $run sh`); kill 'STOP', $witness or die 'no witness';
            $SIG{$signal} = 'IGNORE'; kill $signal, 0; select undef, undef, undef, 0.5; kill 'CONT', $witness;
            waitpid $run, 0; exit $? >> 8";
        for signal in ["INT", "QUIT", "TERM", "HUP"] {
            let app = watching(json!([]));
            let run = app.perl(&counts(signal));
            let mut script = Command::new("perl");
            script.args(["-e", SCRIPT, signal]).arg(run.get_program()).args(run.get_args()).env("AUXIN_SOCKET", app.socket());
            hears_signals(&mut script);
            let (child, mut screen) = start_in_its_own_terminal(script);
            read_to(&mut BufReader::new(screen.try_clone().unwrap()), "ready");
            screen.write_all(b"\n").unwrap();
            assert_eq!(ended(child, screen).0, Some(41), "{signal}");
            assert_eq!(app.asked("run.exit"), exits(41), "{signal}");
        }
    }

    #[test]
    fn service_output_keeps_its_colours_but_cannot_move_the_cursor() {
        let app = App::start(|_, conn| {
            // Clears the screen, renames the window, jumps up a line and redraws the current one.
            conn.log("web", "stdout", "\u{1b}[2J\u{1b}]0;title\u{7}\u{1b}[1A10%\r\u{1b}[32m100%");
            conn.log("web", "stdout", "next");
            conn.ok(json!({}));
        });
        let (code, shown) = in_a_terminal(auxin(&app.socket(), &["logs"]), "");
        assert_eq!(code, Some(0));
        let lines: Vec<&str> = shown.lines().collect();
        assert_eq!(lines.len(), 2, "{shown:?}");
        assert!(lines[0].ends_with("\u{1b}[32m100%\u{1b}[0m"), "colour is kept, and ended: {shown:?}");
        for escape in ["\u{1b}[2J", "\u{1b}]0;", "\u{1b}[1A", "\r"] {
            assert!(!shown.contains(escape), "{escape:?} in {shown:?}");
        }
        assert!(lines.iter().all(|l| l.contains("web |")), "{shown:?}");

        let mut plain = auxin(&app.socket(), &["logs"]);
        plain.env("NO_COLOR", "1");
        assert_eq!(in_a_terminal(plain, ""), (Some(0), "web | 100%\nweb | next\n".into()));
    }

    #[test]
    fn status_colours_repeat_what_the_word_says() {
        let app = App::start(|_, conn| {
            let services: Vec<Value> =
                ["running", "starting", "crashed", "stopped"].iter().map(|s| json!({ "id": s, "name": format!("is-{s}"), "status": s })).collect();
            conn.ok(json!({ "workspace": { "name": "shop", "root": "/s" }, "services": services }));
        });
        let (_, shown) = in_a_terminal(auxin(&app.socket(), &["status"]), "");
        for (status, color) in [("running", "32"), ("starting", "33"), ("crashed", "31"), ("stopped", "2")] {
            assert!(shown.contains(&format!("\u{1b}[{color}m{status}")), "{status} in {shown:?}");
        }
    }

    #[test]
    fn flow_run_colours_the_marks_that_say_the_same() {
        let app = App::start(checkout(json!({ "name": "Get order", "state": "failed" })));
        let (code, shown) = in_a_terminal(auxin(&app.socket(), &["flow", "run", "checkout"]), "");
        assert_eq!(code, Some(1));
        for colored in ["32m✓\u{1b}[0m Create order", "31m✗\u{1b}[0m Get order", "2m-\u{1b}[0m Refund", "31m✗\u{1b}[0m orders", "31mCheckout failed."] {
            assert!(shown.contains(&format!("\u{1b}[{colored}")), "{colored:?} in {shown:?}");
        }
    }

    /// A copy of the CLI in a folder where opening the app only leaves a note: `open` stands in
    /// for macOS's own, and `auxin` for the app that other systems install next to the CLI.
    /// Copied once: macOS kills a program whose file was rewritten after it ran.
    ///
    /// A shell writes the files, not this process: Linux won't run a program that is still open
    /// for writing, and a process that another test is starting could hold a copy of our handle.
    fn install_with_a_fake_app(dir: &Path) {
        const WRITE: &str = r#"
            printf '#!/bin/sh\necho "$@" > "$OPENED"\n' > open
            chmod 755 open
            cp open auxin
            cp "$1" auxin-cli
        "#;
        let written = Command::new("sh").args(["-ec", WRITE, "sh", env!("CARGO_BIN_EXE_auxin-cli")]).current_dir(dir).status().unwrap();
        assert!(written.success());
    }

    fn installed(dir: &Path, args: &[&str]) -> Command {
        let mut command = Command::new(dir.join("auxin-cli"));
        command.args(args).env("AUXIN_SOCKET", dir.join("s")).env("PATH", dir).env("OPENED", dir.join("opened")).env("NO_COLOR", "1");
        command
    }

    #[test]
    fn up_offers_to_open_the_app_and_takes_no_for_an_answer() {
        let dir = Dir::new();
        install_with_a_fake_app(&dir.0);
        for answer in ["n\n", "what\n"] {
            let (code, shown) = in_a_terminal(installed(&dir.0, &["up"]), answer);
            assert_eq!(code, Some(2), "{shown}");
            assert!(shown.contains("Auxin isn't running. Open it now? [Y/n]"), "{shown}");
            assert!(!dir.0.join("opened").exists(), "nothing was opened");
        }
        // Only `up` offers.
        let (code, shown) = in_a_terminal(installed(&dir.0, &["status"]), "");
        assert_eq!((code, shown.contains("[Y/n]")), (Some(2), false), "{shown}");
    }

    #[test]
    fn up_opens_the_app_and_waits_until_its_window_has_loaded() {
        let dir = Dir::new();
        install_with_a_fake_app(&dir.0);
        let (opened, socket) = (dir.0.join("opened"), dir.0.join("s"));
        let requests: Arc<Mutex<Vec<Value>>> = Arc::default();
        let seen = requests.clone();
        thread::spawn(move || {
            while !opened.exists() {
                thread::sleep(std::time::Duration::from_millis(10));
            }
            let listener = UnixListener::bind(&socket).unwrap();
            let asked = seen.clone();
            serve(&listener, &seen, &move |request, conn| match request["cmd"].as_str() {
                Some("up") => starts_checkout(request, conn),
                // The window takes one more try to load.
                _ if asked.lock().unwrap().len() == 1 => conn.fail(json!({ "code": "not_ready", "message": "Auxin is still opening" })),
                _ => conn.ok(json!({ "workspace": null })),
            });
        });
        let (code, shown) = in_a_terminal(installed(&dir.0, &["up", "checkout"]), "\n");
        assert_eq!(code, Some(0), "{shown}");
        assert!(shown.contains("Opening Auxin…"), "{shown}");
        assert!(shown.ends_with("3 services are ready.\n"), "{shown}");
        let asked: Vec<Value> = requests.lock().unwrap().iter().map(|r| r["cmd"].clone()).collect();
        assert_eq!(asked, ["status", "status", "up"]);
        if cfg!(target_os = "macos") {
            assert_eq!(std::fs::read_to_string(dir.0.join("opened")).unwrap(), "-b io.github.venkey-doki.auxin\n");
        }
    }

    #[test]
    fn a_failed_open_says_so() {
        let dir = Dir::new();
        install_with_a_fake_app(&dir.0);
        for name in ["open", "auxin"] {
            std::fs::remove_file(dir.0.join(name)).unwrap();
        }
        let (code, shown) = in_a_terminal(installed(&dir.0, &["up"]), "y\n");
        assert_eq!(code, Some(2));
        assert!(shown.contains("error: Couldn't open Auxin. Open it yourself and try again."), "{shown}");
    }
}
