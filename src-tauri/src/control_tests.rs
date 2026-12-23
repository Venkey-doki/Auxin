//! The control channel with a client and a window that are both this test. `cli/tests/app.rs` runs
//! the real command line tool against it.

use crate::control::*;
use serde_json::{Map, Value, json};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::sync::mpsc;
use tokio::time::{sleep, timeout};

/// An app that listens at an address of its own, with this test as its window.
struct App {
    _dir: tempfile::TempDir,
    address: PathBuf,
    control: Arc<Control>,
    told: mpsc::UnboundedReceiver<(String, Value)>,
    running: tokio::task::JoinHandle<()>,
}

impl App {
    async fn start() -> App {
        let dir = tempfile::tempdir().unwrap();
        let address =
            if cfg!(windows) { format!(r"\\.\pipe\auxin-test-{}", dir.path().file_name().unwrap().to_string_lossy()).into() } else { dir.path().join("s") };
        App::at(dir, address)
    }

    fn at(dir: tempfile::TempDir, address: PathBuf) -> App {
        let (tell, told) = mpsc::unbounded_channel();
        let control = Control::new(move |event, payload| drop(tell.send((event.to_string(), payload))));
        control.window_ready();
        let running = tokio::spawn(control.clone().run(address.clone()));
        App { _dir: dir, address, control, told, running }
    }

    /// What the window is told next.
    async fn next(&mut self) -> (String, Value) {
        timeout(Duration::from_secs(60), self.told.recv()).await.expect("the window is told something").unwrap()
    }

    /// The next request, taken on by the window: its number, its command and its arguments.
    async fn request(&mut self) -> (u64, Value, Value) {
        let (event, mut request) = self.next().await;
        assert_eq!(event, REQUEST);
        let call = request["call"].as_u64().unwrap();
        assert!(self.control.take(call));
        (call, request["cmd"].take(), request["args"].take())
    }

    async fn event(&self, call: u64, name: &str) -> bool {
        self.control.reply(call, vec![object(json!({ "event": name, "data": {} }))], false).await
    }

    async fn finish(&self, call: u64) -> bool {
        self.control.reply(call, vec![object(json!({ "ok": true, "result": call }))], true).await
    }
}

fn object(value: Value) -> Map<String, Value> {
    value.as_object().unwrap().clone()
}

#[cfg(unix)]
type Stream = tokio::net::UnixStream;
#[cfg(windows)]
type Stream = tokio::net::windows::named_pipe::NamedPipeClient;

struct Client(BufReader<Stream>);

impl Client {
    async fn send(&mut self, line: &str) {
        self.0.write_all(format!("{line}\n").as_bytes()).await.unwrap();
    }

    async fn ask(&mut self, id: &str, cmd: &str) {
        self.send(&json!({ "v": 1, "id": id, "cmd": cmd, "args": {} }).to_string()).await;
    }

    /// The next reply; null once the app has hung up.
    async fn reply(&mut self) -> Value {
        let mut line = String::new();
        timeout(Duration::from_secs(60), self.0.read_line(&mut line)).await.expect("an answer").unwrap();
        if line.is_empty() { Value::Null } else { serde_json::from_str(&line).unwrap() }
    }

    async fn code(&mut self) -> String {
        let reply = self.reply().await;
        assert_eq!(reply["ok"], false, "{reply}");
        assert!(!reply["error"]["message"].as_str().unwrap().is_empty());
        reply["error"]["code"].as_str().unwrap().to_string()
    }
}

#[cfg(unix)]
async fn try_connect(address: &Path) -> std::io::Result<Stream> {
    Stream::connect(address).await
}

#[cfg(windows)]
async fn try_connect(address: &Path) -> std::io::Result<Stream> {
    tokio::net::windows::named_pipe::ClientOptions::new().open(address)
}

/// Tries until the app listens.
async fn connect(address: &Path) -> Client {
    for _ in 0..500 {
        if let Ok(stream) = try_connect(address).await {
            return Client(BufReader::new(stream));
        }
        sleep(Duration::from_millis(10)).await;
    }
    panic!("nothing listens at {}", address.display());
}

#[tokio::test]
async fn the_window_answers_and_the_client_reads_it_in_order() {
    let mut app = App::start().await;
    let mut client = connect(&app.address).await;
    client.send(r#"{"v":1,"id":"a","cmd":"up","args":{"target":"checkout"},"mood":"good"}"#).await;
    let (call, cmd, args) = app.request().await;
    assert_eq!((cmd, args), (json!("up"), json!({ "target": "checkout" })));

    for name in ["stage", "ready"] {
        assert!(app.event(call, name).await);
    }
    assert!(app.finish(call).await);
    assert_eq!(client.reply().await, json!({ "id": "a", "event": "stage", "data": {} }));
    assert_eq!(client.reply().await, json!({ "id": "a", "event": "ready", "data": {} }));
    assert_eq!(client.reply().await, json!({ "id": "a", "ok": true, "result": call }));

    assert!(!app.event(call, "late").await, "nothing follows the result");
    assert!(!app.finish(call).await, "there is one result");
}

#[tokio::test]
async fn one_connection_can_ask_several_things_at_once() {
    let mut app = App::start().await;
    let mut client = connect(&app.address).await;
    client.ask("slow", "logs").await;
    client.ask("quick", "status").await;
    let (slow, ..) = app.request().await;
    let (quick, ..) = app.request().await;
    assert!(app.finish(quick).await && app.finish(slow).await);
    assert_eq!([client.reply().await["id"].take(), client.reply().await["id"].take()], ["quick", "slow"]);
}

#[tokio::test]
async fn a_request_that_makes_no_sense_gets_a_clear_error_and_the_next_one_works() {
    let mut app = App::start().await;
    let mut client = connect(&app.address).await;
    for (line, id, code) in [
        ("status", json!(null), "bad_json"),
        ("[1]", json!(null), "bad_json"),
        ("", json!(null), "bad_json"),
        (r#"{"v":2,"id":"2","cmd":"status"}"#, json!("2"), "bad_version"),
        (r#"{"id":"3","cmd":"status"}"#, json!("3"), "bad_version"),
        // Taken for "no arguments", this would stop every service.
        (r#"{"v":1,"id":"4","cmd":"down","args":"checkout"}"#, json!("4"), "bad_args"),
    ] {
        client.send(line).await;
        let reply = client.reply().await;
        assert_eq!((&reply["id"], &reply["ok"], &reply["error"]["code"]), (&id, &json!(false), &json!(code)), "{line}");
        assert!(reply["error"]["message"].as_str().unwrap().len() > 20, "{reply}");
    }
    client.send(r#"{"v":1,"id":"5","cmd":"status"}"#).await;
    let (call, _, args) = app.request().await;
    assert_eq!(args, json!({}), "arguments can be left out");
    assert!(app.finish(call).await);
    assert_eq!(client.reply().await["id"], "5");
}

#[tokio::test]
async fn an_endless_request_is_refused() {
    let app = App::start().await;
    let mut client = connect(&app.address).await;
    client.0.write_all(&[b'x'; 1 << 20]).await.unwrap();
    assert_eq!(client.code().await, "bad_json");
}

#[tokio::test]
async fn a_window_that_has_not_loaded_is_not_ready() {
    let mut app = App::start().await;
    app.control.window_left();
    let mut client = connect(&app.address).await;
    client.ask("1", "status").await;
    assert_eq!(client.code().await, "not_ready");

    app.control.window_ready();
    client.ask("2", "status").await;
    let (call, ..) = app.request().await;
    assert!(app.finish(call).await);
    assert_eq!(client.reply().await["id"], "2");
}

#[tokio::test]
async fn a_reload_ends_what_the_window_was_doing() {
    let mut app = App::start().await;
    let mut client = connect(&app.address).await;
    client.ask("1", "logs").await;
    let (call, ..) = app.request().await;
    app.control.window_left();
    assert_eq!(client.code().await, "not_ready");
    assert!(!app.finish(call).await);
}

/// Lets time pass for timers only: the connection is real, and needs the real clock.
async fn skip(time: Duration) {
    tokio::time::pause();
    tokio::time::advance(time).await;
    tokio::time::resume();
}

#[tokio::test]
async fn a_window_that_does_not_react_is_not_ready() {
    let mut app = App::start().await;
    let mut client = connect(&app.address).await;
    client.ask("1", "up").await;
    let (_, request) = app.next().await;
    skip(Duration::from_secs(5)).await;
    assert_eq!(client.code().await, "not_ready");
    assert!(!app.control.take(request["call"].as_u64().unwrap()), "the client was told no, so it mustn't start late");

    // One that has started may take its time.
    client.ask("2", "up").await;
    let (call, ..) = app.request().await;
    skip(Duration::from_secs(600)).await;
    assert!(app.finish(call).await);
    assert_eq!(client.reply().await["ok"], true);
}

#[tokio::test]
async fn a_client_that_leaves_cancels_only_its_own_requests() {
    let mut app = App::start().await;
    let (mut stays, mut leaves) = (connect(&app.address).await, connect(&app.address).await);
    stays.ask("1", "logs").await;
    let (kept, ..) = app.request().await;
    leaves.ask("1", "status").await;
    let (done, ..) = app.request().await;
    assert!(app.finish(done).await);
    leaves.ask("2", "up").await;
    let (cancelled, ..) = app.request().await;

    drop(leaves);
    assert_eq!(app.next().await, (CLOSED.to_string(), json!(cancelled)));
    assert!(!app.event(cancelled, "stage").await && !app.finish(cancelled).await);
    assert!(app.finish(kept).await);
    assert_eq!(stays.reply().await["ok"], true);
}

#[tokio::test]
async fn a_client_that_does_not_read_holds_the_window_back() {
    let mut app = App::start().await;
    let mut client = connect(&app.address).await;
    client.ask("1", "logs").await;
    let (call, ..) = app.request().await;
    let line = object(json!({ "event": "log", "data": "x".repeat(100_000) }));
    let mut sent = 0;
    while let Ok(heard) = timeout(Duration::from_millis(500), app.control.reply(call, vec![line.clone()], false)).await {
        assert!(heard);
        sent += 1;
        assert!(sent < 1000, "lines pile up in memory");
    }
    // It goes on as soon as the client reads again.
    for _ in 0..sent {
        assert_eq!(client.reply().await["event"], "log");
    }
    assert!(app.event(call, "log").await);
}

#[tokio::test]
async fn a_second_app_does_not_take_over_until_the_first_is_gone() {
    let mut first = App::start().await;
    drop(connect(&first.address).await);
    let mut second = App::at(tempfile::tempdir().unwrap(), first.address.clone());
    // Until the first app is gone, everyone gets through to it.
    for id in ["1", "2", "3"] {
        let mut client = connect(&first.address).await;
        client.ask(id, "status").await;
        let (call, ..) = first.request().await;
        assert!(first.finish(call).await);
        sleep(Duration::from_millis(50)).await;
    }
    assert!(second.told.is_empty());
    assert_eq!(second.control.window_ready(), None, "that's nothing to complain about");

    first.running.abort();
    let _ = (&mut first.running).await;
    // A program that another test is just starting has a copy of the first app's socket for a moment. A client that
    // gets through to that one is hung up on, and tries again.
    loop {
        let mut client = connect(&second.address).await;
        let _ = client.0.write_all(b"{\"v\":1,\"id\":\"1\",\"cmd\":\"status\"}\n").await;
        tokio::select! {
            _ = second.request() => break,
            answer = client.0.read_u8() => assert!(answer.is_err(), "the second app answers by itself"),
        }
    }
}

#[cfg(unix)]
mod unix {
    use super::*;
    use std::os::unix::fs::{FileTypeExt, PermissionsExt};
    use std::os::unix::net::UnixListener;

    #[tokio::test]
    async fn a_socket_left_behind_by_a_crash_is_replaced() {
        let dir = tempfile::tempdir().unwrap();
        let address = dir.path().join("s");
        drop(UnixListener::bind(&address).unwrap());
        // Until no program that another test is just starting has a copy of it.
        while try_connect(&address).await.is_ok() {
            sleep(Duration::from_millis(10)).await;
        }

        let mut app = App::at(dir, address);
        let mut client = connect(&app.address).await;
        client.ask("1", "status").await;
        app.request().await;
    }

    #[tokio::test]
    async fn another_user_cannot_connect() {
        let dir = tempfile::tempdir().unwrap();
        let address = dir.path().join("s");
        let mut listener = Listener::bind(&address).unwrap().unwrap();
        let mode = std::fs::metadata(&address).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600, "only its owner may open it");

        // Someone who gets past that is still turned away. This test has one user, so the app gets another.
        let _me = try_connect(&address).await.unwrap();
        assert!(listener.accept().await.is_ok());
        listener.owner += 1;
        let mut stranger = Client(BufReader::new(try_connect(&address).await.unwrap()));
        assert!(listener.accept().await.is_err());
        assert_eq!(stranger.reply().await, Value::Null, "hung up without a word");
    }

    #[tokio::test]
    async fn an_address_that_cannot_work_is_explained_to_the_window() {
        let dir = tempfile::tempdir().unwrap();
        let too_long = dir.path().join("s".repeat(120));
        let notes = dir.path().join("notes.txt");
        std::fs::write(&notes, "mine").unwrap();
        let in_a_file = notes.join("s");
        for (address, reason) in [(&too_long, "too long"), (&notes, "notes.txt"), (&in_a_file, "notes.txt")] {
            let control = Control::new(|_, _| ());
            control.clone().run(address.clone()).await;
            let problem = control.window_ready().expect("a problem");
            assert!(problem.contains(reason) && problem.contains(address.to_str().unwrap()), "{problem}");
        }
        assert_eq!(std::fs::read_to_string(&notes).unwrap(), "mine", "a file that isn't a socket is left alone");
    }

    #[tokio::test]
    async fn the_socket_is_a_socket_in_a_folder_it_creates() {
        let dir = tempfile::tempdir().unwrap();
        let address = dir.path().join("new/folder/s");
        let _listener = Listener::bind(&address).unwrap().unwrap();
        assert!(std::fs::metadata(&address).unwrap().file_type().is_socket());
    }
}
