//! Opening the desktop app from the terminal.

use crate::client::{address, request_at};
use crate::error::Error;
use serde_json::json;
use std::io::{self, IsTerminal, Write};
use std::path::Path;
use std::process::Command;
use std::time::{Duration, Instant};

/// Offers to open the app, and returns once it answers.
pub fn offer() -> Result<(), Error> {
    // In a script there is nobody to ask, so the app is just closed.
    let someone_there = io::stdin().is_terminal() && io::stderr().is_terminal();
    if !someone_there || !said_yes() {
        return Err(Error::NotRunning);
    }
    if launch().is_err() {
        return Err(Error::Broken("Couldn't open Auxin. Open it yourself and try again.".into()));
    }
    let _ = writeln!(io::stderr(), "Opening Auxin…");
    wait(&address(), Duration::from_secs(30))
}

fn said_yes() -> bool {
    let _ = write!(io::stderr(), "Auxin isn't running. Open it now? [Y/n] ");
    let mut answer = String::new();
    // Nothing at all, not even Enter, is Ctrl-D: a no.
    let answered = io::stdin().read_line(&mut answer).is_ok_and(|length| length > 0);
    answered && matches!(answer.trim().to_lowercase().as_str(), "" | "y" | "yes")
}

#[cfg(target_os = "macos")]
fn launch() -> io::Result<()> {
    // `output` keeps its own error message off the screen.
    let opened = Command::new("open").args(["-b", crate::client::APP_ID]).output()?;
    if opened.status.success() { Ok(()) } else { Err(io::ErrorKind::NotFound.into()) }
}

/// The app is installed next to this tool, which people run through a link.
#[cfg(not(target_os = "macos"))]
fn app() -> io::Result<std::path::PathBuf> {
    let me = std::env::current_exe()?;
    // Not on Windows, where that link is a script. This would give `\\?\C:\…`, which few programs understand, and the app
    // would put it into that script.
    #[cfg(unix)]
    let me = me.canonicalize()?;
    let app = me.with_file_name(format!("auxin{}", std::env::consts::EXE_SUFFIX));
    if app == me { Err(io::ErrorKind::NotFound.into()) } else { Ok(app) }
}

#[cfg(not(target_os = "macos"))]
fn launch() -> io::Result<()> {
    let mut command = Command::new(app()?);
    command.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
    // Its own process group, so Ctrl-C here doesn't close the app.
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    command.spawn().map(drop)
}

/// Waits until the app has loaded its window, not merely started.
fn wait(address: &Path, limit: Duration) -> Result<(), Error> {
    let deadline = Instant::now() + limit;
    loop {
        match request_at(address, "status", json!({}), |_, _| Ok(())) {
            Err(e) if e.is_opening() && Instant::now() < deadline => std::thread::sleep(Duration::from_millis(200)),
            Err(e) if e.is_opening() => return Err(Error::Broken("Auxin is taking a while to open. Try again when its window is up.".into())),
            other => return other.map(drop),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn the_app_gets_a_path_that_other_programs_understand() {
        // It puts its own path into the `auxin` command, which is a script there.
        let app = app().unwrap();
        assert_eq!(app, std::env::current_exe().unwrap().with_file_name("auxin.exe"));
        assert!(!app.to_string_lossy().starts_with(r"\\?\"), "{}", app.display());
    }

    #[test]
    fn waiting_for_the_app_ends() {
        let nowhere = std::env::temp_dir().join("auxin-nobody-listens-here");
        let result = wait(&nowhere, Duration::ZERO);
        assert!(matches!(result, Err(Error::Broken(message)) if message.contains("taking a while to open")));
    }
}
