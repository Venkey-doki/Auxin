//! The connection to the running app: one JSON object per line, over a Unix socket or, on
//! Windows, a named pipe. Closing it cancels whatever is still going on.

use crate::error::Error;
use serde_json::{Value, json};
use std::io::{self, BufRead, BufReader, Write};
#[cfg(unix)]
use std::os::unix::net::SocketAddr;
use std::path::{Path, PathBuf};

/// The app's bundle identifier, which also names its config folder.
pub const APP_ID: &str = "io.github.venkey-doki.auxin";

#[cfg(unix)]
type Stream = std::os::unix::net::UnixStream;
/// The standard library opens a named pipe like a file. One handle can't read and write at the
/// same time, which `request_at` never does.
#[cfg(windows)]
type Stream = std::fs::File;

/// Sends one command to the app and waits for its answer. `on_event` gets the events that come
/// before it; an error from there hangs up.
pub fn request(cmd: &str, args: Value, on_event: impl FnMut(&str, &Value) -> Result<(), Error>) -> Result<Value, Error> {
    request_at(&address(), cmd, args, on_event)
}

pub fn request_at(address: &Path, cmd: &str, args: Value, mut on_event: impl FnMut(&str, &Value) -> Result<(), Error>) -> Result<Value, Error> {
    let mut stream = open(address).map_err(|e| match e.kind() {
        // A socket file left behind by a crash refuses the connection.
        io::ErrorKind::NotFound | io::ErrorKind::ConnectionRefused => Error::NotRunning,
        _ => Error::Broken(format!("Can't reach Auxin: {e}.")),
    })?;
    // Each request has a connection to itself, so every reply on it is ours and the id says nothing.
    let request = format!("{}\n", json!({ "v": 1, "id": "1", "cmd": cmd, "args": args }));
    stream.write_all(request.as_bytes()).map_err(|_| hung_up())?;

    let mut replies = BufReader::new(stream);
    let mut line = Vec::new();
    loop {
        line.clear();
        if replies.read_until(b'\n', &mut line).map_err(|_| hung_up())? == 0 {
            return Err(hung_up());
        }
        let mut reply: Value = serde_json::from_slice(&line).map_err(|_| nonsense())?;
        if let Some(event) = reply["event"].as_str() {
            on_event(event, &reply["data"])?;
            continue;
        }
        return match reply["ok"].as_bool() {
            Some(true) => Ok(reply["result"].take()),
            Some(false) => Err(Error::Refused((&reply["error"]).into())),
            None => Err(nonsense()),
        };
    }
}

fn hung_up() -> Error {
    Error::Broken("Auxin closed the connection before it finished.".into())
}

/// The app and this tool don't speak the same language.
pub fn nonsense() -> Error {
    Error::Broken("Auxin sent an answer this tool doesn't understand. Update both to the same version.".into())
}

#[cfg(unix)]
fn open(address: &Path) -> io::Result<Stream> {
    // The app says the same when it can't listen there.
    if SocketAddr::from_pathname(address).is_err() {
        let length = address.as_os_str().len();
        return Err(io::Error::other(format!(
            "the path is too long for a socket ({length} bytes). Set AUXIN_SOCKET to a shorter one, for the app and for the auxin command"
        )));
    }
    Stream::connect(address)
}

#[cfg(windows)]
fn open(address: &Path) -> io::Result<Stream> {
    use std::os::windows::fs::OpenOptionsExt;
    const ERROR_PIPE_BUSY: i32 = 231;
    // Another program may have taken the pipe's name while the app is closed. This lets it see
    // who we are, but not act as us, which Windows would otherwise allow.
    const SECURITY_IDENTIFICATION: u32 = 0x0001_0000;
    let mut tries = 0;
    loop {
        match std::fs::OpenOptions::new().read(true).write(true).security_qos_flags(SECURITY_IDENTIFICATION).open(address) {
            // Every instance of the pipe is taken until the app adds another, a moment later.
            Err(e) if e.raw_os_error() == Some(ERROR_PIPE_BUSY) && tries < 50 => tries += 1,
            other => return other,
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
}

/// Where the app listens. AUXIN_SOCKET changes it, for the app as well.
pub fn address() -> PathBuf {
    match std::env::var_os("AUXIN_SOCKET") {
        Some(address) if !address.is_empty() => address.into(),
        _ => default_address(),
    }
}

#[cfg(windows)]
fn default_address() -> PathBuf {
    format!(r"\\.\pipe\{APP_ID}").into()
}

#[cfg(unix)]
fn default_address() -> PathBuf {
    let home = std::env::home_dir().unwrap_or_default();
    socket_in(&home, std::env::var_os("XDG_CONFIG_HOME").map(PathBuf::from))
}

/// The socket is in the app's config folder, which Tauri picks by these rules.
#[cfg(unix)]
fn socket_in(home: &Path, xdg_config: Option<PathBuf>) -> PathBuf {
    let config = if cfg!(target_os = "macos") {
        home.join("Library/Application Support")
    } else {
        xdg_config.filter(|dir| dir.is_absolute()).unwrap_or_else(|| home.join(".config"))
    };
    config.join(APP_ID).join("auxin.sock")
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn the_socket_is_in_the_apps_config_folder() {
        let socket = |xdg: Option<&str>| socket_in(Path::new("/home/me"), xdg.map(PathBuf::from)).to_string_lossy().into_owned();
        if cfg!(target_os = "macos") {
            let expected = "/home/me/Library/Application Support/io.github.venkey-doki.auxin/auxin.sock";
            assert_eq!([socket(None), socket(Some("/xdg"))], [expected, expected]);
        } else {
            assert_eq!(socket(None), "/home/me/.config/io.github.venkey-doki.auxin/auxin.sock");
            assert_eq!(socket(Some("")), socket(None));
            assert_eq!(socket(Some("/xdg")), "/xdg/io.github.venkey-doki.auxin/auxin.sock");
        }
    }

    #[test]
    fn an_address_that_cannot_work_is_not_reported_as_closed() {
        // Longer than any system allows. A path that isn't a socket won't do here:
        // Linux refuses the connection, just as it does for a socket left behind by a crash.
        let too_long = Path::new("/tmp").join("s".repeat(200));
        let result = request_at(&too_long, "status", json!({}), |_, _| Ok(()));
        assert!(matches!(result, Err(Error::Broken(message)) if message.starts_with("Can't reach Auxin: ")));
    }
}
