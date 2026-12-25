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
    // Any program on this computer can take the pipe's name while the app is closed. This lets it see who we are, but
    // not act as us, which Windows would otherwise allow.
    const SECURITY_IDENTIFICATION: u32 = 0x0001_0000;
    let mut tries = 0;
    loop {
        match std::fs::OpenOptions::new().read(true).write(true).security_qos_flags(SECURITY_IDENTIFICATION).open(address) {
            // Every instance of the pipe is taken until the app adds another, a moment later.
            Err(e) if e.raw_os_error() == Some(ERROR_PIPE_BUSY) && tries < 50 => tries += 1,
            // What it answers goes into the user's command, so it has to be the user's own.
            Ok(pipe) if !is_ours(&pipe)? => return Err(io::Error::other("a program of another user has its address")),
            other => return other,
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
}

/// Whether the other end of a pipe belongs to this user. Only administrators can give what they make to somebody else.
#[cfg(windows)]
fn is_ours(pipe: &Stream) -> io::Result<bool> {
    use std::ffi::c_void;
    use std::os::windows::io::AsRawHandle;
    use std::ptr::null_mut;
    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn GetSecurityInfo(
            object: *mut c_void,
            kind: i32,
            parts: u32,
            owner: *mut *mut c_void,
            group: *mut *mut c_void,
            dacl: *mut *mut c_void,
            sacl: *mut *mut c_void,
            all: *mut *mut c_void,
        ) -> u32;
        fn OpenProcessToken(process: *mut c_void, access: u32, token: *mut *mut c_void) -> i32;
        fn GetTokenInformation(token: *mut c_void, class: i32, info: *mut c_void, size: u32, needed: *mut u32) -> i32;
        fn EqualSid(one: *mut c_void, other: *mut c_void) -> i32;
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetCurrentProcess() -> *mut c_void;
        fn CloseHandle(handle: *mut c_void) -> i32;
        fn LocalFree(memory: *mut c_void) -> *mut c_void;
    }
    const SE_KERNEL_OBJECT: i32 = 6;
    const OWNER_SECURITY_INFORMATION: u32 = 1;
    const TOKEN_QUERY: u32 = 8;
    /// The user, and who owns what they make: for a program run as administrator, that is all administrators.
    const TOKEN_USER_AND_OWNER: [i32; 2] = [1, 4];

    let (mut owner, mut all, mut token) = (null_mut(), null_mut(), null_mut());
    // SAFETY: every pointer is null, where that is allowed, or to a variable that outlives the call. `owner` points into
    // `all`, which is freed last. Both kinds of `info` begin with a pointer to the rest, and this is more than they need.
    unsafe {
        let error =
            GetSecurityInfo(pipe.as_raw_handle(), SE_KERNEL_OBJECT, OWNER_SECURITY_INFORMATION, &mut owner, null_mut(), null_mut(), null_mut(), &mut all);
        if error != 0 {
            return Err(io::Error::from_raw_os_error(error.cast_signed()));
        }
        let ours = OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) != 0
            && TOKEN_USER_AND_OWNER.iter().any(|&class| {
                let mut info = [null_mut::<c_void>(); 32];
                GetTokenInformation(token, class, info.as_mut_ptr().cast(), size_of_val(&info) as u32, &mut 0) != 0 && EqualSid(owner, info[0]) != 0
            });
        CloseHandle(token);
        LocalFree(all);
        Ok(ours)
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
