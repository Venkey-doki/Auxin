//! The local socket that the `auxin` command (`cli/`) talks to: a Unix socket in the config folder,
//! or a named pipe on Windows. One JSON object per line:
//!
//! ```text
//! → {"v":1,"id":"1","cmd":"up","args":{"target":"checkout"}}
//! ← {"id":"1","event":"stage","data":{…}}      any number of these
//! ← {"id":"1","ok":true,"result":{…}}          then one of these, or
//! ← {"id":"1","ok":false,"error":{"code":"…","message":"…"}}
//! ```
//!
//! The window carries the commands out (`src/state/control.ts`), because groups, logs and flows live
//! there. This side owns the connections: it numbers each request, hands it to the window, and tells
//! the window when a client hangs up, which cancels what that client asked for.

use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::sync::mpsc::{OwnedPermit, Sender, channel};
use tokio::time::sleep;

/// Tells the window about a request: `{ call, cmd, args }`.
pub const REQUEST: &str = "auxin://control";
/// Tells the window that the client of a request it has taken is gone: its `call`.
pub const CLOSED: &str = "auxin://control-closed";

const VERSION: u64 = 1;
/// A window that works takes a request at once. One that crashed or hangs never does.
const TAKE_LIMIT: Duration = Duration::from_secs(5);
/// Far more than any request needs.
const MAX_REQUEST: u64 = 1 << 20;
/// How many replies wait for a client that isn't reading before the window has to wait too.
const QUEUE: usize = 16;

type Reply = Map<String, Value>;
/// Sends the window an event.
type TellWindow = Box<dyn Fn(&str, Value) + Send + Sync>;

pub struct Control {
    tell_window: TellWindow,
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    window_ready: bool,
    calls: HashMap<u64, Call>,
    last_call: u64,
    /// Why nothing can connect, if so.
    problem: Option<String>,
}

/// A request that hasn't had its result.
struct Call {
    /// The client's own name for it.
    id: Value,
    /// The window has started on it.
    taken: bool,
    replies: Sender<String>,
    /// A place in the queue for the result, so that sending it never has to wait.
    result: OwnedPermit<String>,
}

impl Call {
    fn refuse(self, code: &str, message: &str) {
        self.result.send(refusal(&self.id, code, message));
    }
}

fn line(id: &Value, mut reply: Reply) -> String {
    reply.insert("id".into(), id.clone());
    format!("{}\n", Value::Object(reply))
}

fn refusal(id: &Value, code: &str, message: &str) -> String {
    line(id, Map::from_iter([("ok".into(), json!(false)), ("error".into(), json!({ "code": code, "message": message }))]))
}

impl Control {
    pub fn new(tell_window: impl Fn(&str, Value) + Send + Sync + 'static) -> Arc<Self> {
        Arc::new(Control { tell_window: Box::new(tell_window), state: Mutex::default() })
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap()
    }

    /// Listens for as long as the app runs. While another Auxin has the address, waits for it to close.
    pub async fn run(self: Arc<Self>, address: PathBuf) {
        let mut listener = loop {
            match Listener::bind(&address) {
                Ok(Some(listener)) => break listener,
                Ok(None) => sleep(Duration::from_secs(2)).await,
                Err(e) => {
                    self.state().problem = Some(format!("Auxin can't listen at {}: {e}", address.display()));
                    return;
                }
            }
        };
        loop {
            match listener.accept().await {
                Ok(stream) => drop(tokio::spawn(self.clone().serve(stream))),
                // Out of file descriptors and the like; don't spin.
                Err(_) => sleep(Duration::from_millis(100)).await,
            }
        }
    }

    async fn serve(self: Arc<Self>, stream: impl AsyncRead + AsyncWrite + Send + 'static) {
        let (reader, mut writer) = tokio::io::split(stream);
        let (replies, mut queue) = channel::<String>(QUEUE);
        // Ends once this function and every call are done with `replies`.
        tokio::spawn(async move {
            while let Some(text) = queue.recv().await {
                if writer.write_all(text.as_bytes()).await.is_err() {
                    break;
                }
            }
        });
        let mut reader = BufReader::new(reader);
        let mut request = Vec::new();
        while let Ok(1..) = (&mut reader).take(MAX_REQUEST).read_until(b'\n', &mut request).await {
            self.ask(&request, &replies).await;
            if !request.ends_with(b"\n") {
                break;
            }
            request.clear();
        }
        let gone: Vec<(u64, Call)> = self.state().calls.extract_if(|_, call| call.replies.same_channel(&replies)).collect();
        for (number, _) in gone.iter().filter(|(_, call)| call.taken) {
            (self.tell_window)(CLOSED, json!(number));
        }
    }

    /// Hands a request to the window, or refuses it.
    async fn ask(self: &Arc<Self>, request: &[u8], replies: &Sender<String>) {
        // Fails when the client no longer reads.
        let Ok(result) = replies.clone().reserve_owned().await else { return };
        let mut request: Map<String, Value> = match serde_json::from_slice(request) {
            Ok(request) => request,
            Err(e) => return drop(result.send(refusal(&Value::Null, "bad_json", &format!("A request has to be a JSON object on one line: {e}")))),
        };
        let mut field = |name: &str| request.remove(name).unwrap_or_default();
        let call = Call { id: field("id"), taken: false, replies: replies.clone(), result };
        if field("v") != json!(VERSION) {
            return call.refuse(
                "bad_version",
                &format!("This Auxin only understands version {VERSION} requests. Update the app and the auxin command to the same version."),
            );
        }
        let args = match field("args") {
            Value::Null => json!({}),
            args @ Value::Object(_) => args,
            _ => return call.refuse("bad_args", "The arguments have to be a JSON object."),
        };
        let number = {
            let mut state = self.state();
            if !state.window_ready {
                drop(state);
                return call.refuse("not_ready", "Auxin is still opening. Try again in a moment.");
            }
            state.last_call += 1;
            let number = state.last_call;
            state.calls.insert(number, call);
            number
        };
        (self.tell_window)(REQUEST, json!({ "call": number, "cmd": field("cmd"), "args": args }));

        let control = self.clone();
        tokio::spawn(async move {
            sleep(TAKE_LIMIT).await;
            let ignored = control.state().calls.extract_if(|n, call| *n == number && !call.taken).next();
            if let Some((_, call)) = ignored {
                call.refuse("not_ready", "Auxin's window isn't responding.");
            }
        });
    }

    /// The window can carry out commands from now on. Returns why none can arrive, if so.
    pub fn window_ready(&self) -> Option<String> {
        let mut state = self.state();
        state.window_ready = true;
        state.problem.clone()
    }

    /// The window is loading again, and has forgotten what it was doing.
    pub fn window_left(&self) {
        let mut state = self.state();
        state.window_ready = false;
        for (_, call) in state.calls.drain() {
            call.refuse("not_ready", "Auxin's window was reloaded before this was done.");
        }
    }

    /// The window starts on a request. False if it mustn't: the client has left, or was told that
    /// the window isn't responding.
    pub fn take(&self, call: u64) -> bool {
        self.state().calls.get_mut(&call).map(|call| call.taken = true).is_some()
    }

    /// Passes the window's replies on; with `last`, they end with the result. Waits while the client
    /// has too much left to read. False once nobody is there to read them.
    pub async fn reply(&self, call: u64, replies: Vec<Reply>, last: bool) -> bool {
        let text = |id: &Value| replies.into_iter().map(|reply| line(id, reply)).collect();
        if last {
            let Some(call) = self.state().calls.remove(&call) else { return false };
            call.result.send(text(&call.id));
            return true;
        }
        let Some((text, queue)) = self.state().calls.get(&call).map(|call| (text(&call.id), call.replies.clone())) else { return false };
        queue.send(text).await.is_ok()
    }
}

#[cfg(unix)]
pub use unix::Listener;
#[cfg(windows)]
pub use windows::Listener;

#[cfg(unix)]
mod unix {
    use super::*;
    use std::fs::{self, File, Permissions, TryLockError};
    use std::os::unix::fs::{FileTypeExt, MetadataExt, PermissionsExt};
    use std::os::unix::net::SocketAddr;
    use tokio::net::{UnixListener, UnixStream};

    pub struct Listener {
        socket: UnixListener,
        /// The only user who may connect.
        pub owner: u32,
        /// Tells other Auxins that the socket is in use. The system lets go of it even after a crash.
        _lock: File,
    }

    impl Listener {
        /// None if another Auxin has this address. Must run inside the tokio runtime.
        pub fn bind(address: &Path) -> io::Result<Option<Self>> {
            if SocketAddr::from_pathname(address).is_err() {
                let length = address.as_os_str().len();
                return Err(io::Error::other(format!(
                    "the path is too long for a socket ({length} bytes). Set AUXIN_SOCKET to a shorter one, for the app and for the auxin command"
                )));
            }
            if let Some(folder) = address.parent() {
                fs::create_dir_all(folder)?;
            }
            let mut lock = address.as_os_str().to_owned();
            lock.push(".lock");
            let lock = File::create(lock)?;
            match lock.try_lock() {
                Ok(()) => {}
                Err(TryLockError::WouldBlock) => return Ok(None),
                Err(TryLockError::Error(e)) => return Err(e),
            }
            // With the lock ours, a socket that is still there was left behind. Any other file isn't ours to delete.
            if fs::symlink_metadata(address).is_ok_and(|file| file.file_type().is_socket()) {
                fs::remove_file(address)?;
            }
            let socket = UnixListener::bind(address)?;
            fs::set_permissions(address, Permissions::from_mode(0o600))?;
            Ok(Some(Listener { socket, owner: fs::metadata(address)?.uid(), _lock: lock }))
        }

        pub async fn accept(&mut self) -> io::Result<UnixStream> {
            let (stream, _) = self.socket.accept().await?;
            // The file's mode keeps other users out, except in the moment before it was set.
            if stream.peer_cred()?.uid() != self.owner {
                return Err(io::ErrorKind::PermissionDenied.into());
            }
            Ok(stream)
        }
    }
}

#[cfg(windows)]
mod windows {
    use super::*;
    use tokio::net::windows::named_pipe::{NamedPipeServer, ServerOptions};

    pub struct Listener {
        address: PathBuf,
        /// The end of the pipe that the next client gets.
        next: NamedPipeServer,
    }

    /// With Windows' default permissions, only this user, administrators and the system can write to
    /// the pipe, and a client that can't write can't ask for anything.
    fn pipe(address: &Path, first: bool) -> io::Result<NamedPipeServer> {
        ServerOptions::new().first_pipe_instance(first).reject_remote_clients(true).create(address)
    }

    impl Listener {
        /// None if another Auxin has this address. Must run inside the tokio runtime.
        pub fn bind(address: &Path) -> io::Result<Option<Self>> {
            match pipe(address, true) {
                Ok(next) => Ok(Some(Listener { address: address.into(), next })),
                // Being the first is denied to everyone else.
                Err(e) if e.kind() == io::ErrorKind::PermissionDenied => Ok(None),
                Err(e) => Err(e),
            }
        }

        pub async fn accept(&mut self) -> io::Result<NamedPipeServer> {
            if let Err(e) = self.next.connect().await {
                // A client that left already; make room for another.
                let _ = self.next.disconnect();
                return Err(e);
            }
            let next = pipe(&self.address, false)?;
            Ok(std::mem::replace(&mut self.next, next))
        }
    }
}
