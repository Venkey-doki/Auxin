//! The signals that end a program end this one as Quit does, so that its services don't go on without it: a plain
//! `kill`, Ctrl-C under `tauri dev`, and the closing of the terminal it was started in.

use crate::process::Manager;
use std::io::{Read as _, Result, pipe};
use std::os::fd::IntoRawFd as _;
use std::process::exit;
use std::sync::Arc;
use std::sync::atomic::{AtomicI32, Ordering::SeqCst};
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Manager as _, Runtime};

/// Longer than quitting can take: that stops what was started while the services were being stopped.
const PATIENCE: Duration = Duration::from_secs(5);

/// Where the handler notes that one has come.
static NOTES: AtomicI32 = AtomicI32::new(-1);

extern "C" fn received(_: i32) {
    // SAFETY: a system call that reads the one byte. A signal handler may do little else.
    unsafe { libc::write(NOTES.load(SeqCst), [0u8].as_ptr().cast(), 1) };
}

/// Stops the services at the first of these signals, and then ends the app with `quit`. Further ones change nothing.
pub fn quit_on_signals<R: Runtime>(app: AppHandle<R>, quit: impl FnOnce(&AppHandle<R>) + Send + 'static) -> Result<()> {
    let (mut notes, writer) = pipe()?;
    NOTES.store(writer.into_raw_fd(), SeqCst);
    let handler = received as extern "C" fn(i32) as libc::sighandler_t;
    for number in [libc::SIGTERM, libc::SIGINT, libc::SIGHUP] {
        // SAFETY: the handler only does what one may.
        unsafe {
            // One that was ignored, as SIGHUP is under nohup, stays ignored.
            if libc::signal(number, handler) == libc::SIG_IGN {
                libc::signal(number, libc::SIG_IGN);
            }
        }
    }
    thread::spawn(move || {
        if notes.read_exact(&mut [0]).is_ok() {
            // Not left to the end of the app: that is up to the main thread, which can hang or wait for a dialog.
            app.state::<Arc<Manager<R>>>().shutdown_all();
            quit(&app);
            thread::sleep(PATIENCE);
            exit(0);
        }
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::process::StartSpec;
    use std::fs;
    use std::os::unix::process::CommandExt as _;
    use std::path::Path;
    use std::process::{Child, Command, Stdio};
    use std::thread::sleep;

    /// Takes a second to clean up, unless a second SIGTERM cuts that short. What it starts comes before the trap: a child
    /// that was only just forked has the shell's own trap, and would clean up too.
    const SERVICE: &str = r#"exec sh -c 'sleep 30 & trap "echo told >> log; sleep 1 && echo cleaned up >> log; exit" TERM; echo $$ > pid; wait'"#;

    /// Not a test of its own, but the app that the others send signals to.
    #[test]
    #[ignore = "the tests below start it"]
    fn app_with_a_service() {
        let (Ok(folder), Ok(main)) = (std::env::var("AUXIN_TEST_FOLDER"), std::env::var("AUXIN_TEST_MAIN")) else { return };
        let app = tauri::test::mock_app();
        let manager = Arc::new(Manager::new(app.handle().clone()));
        app.manage(manager.clone());
        let quit = move |_: &AppHandle<_>| {
            if main != "stuck" {
                exit(7)
            }
        };
        quit_on_signals(app.handle().clone(), quit).unwrap();
        manager.start(StartSpec { id: "s".into(), command: SERVICE.into(), cwd: folder, ..Default::default() }).unwrap();
        sleep(Duration::from_secs(30));
        panic!("nothing ended it");
    }

    /// Starts it, with SIGHUP as `hangup` says, and waits for its service. Returns the service's process as well.
    fn start(folder: &Path, main: &str, hangup: libc::sighandler_t) -> (Child, i32) {
        let mut app = Command::new(std::env::current_exe().unwrap());
        app.args(["--exact", "signals::tests::app_with_a_service", "--ignored"]).env("AUXIN_TEST_FOLDER", folder).env("AUXIN_TEST_MAIN", main);
        // Whoever runs the tests may have some ignored, and that is passed on.
        // SAFETY: only system calls, as is needed between fork and exec.
        unsafe {
            app.pre_exec(move || {
                libc::signal(libc::SIGTERM, libc::SIG_DFL);
                libc::signal(libc::SIGINT, libc::SIG_DFL);
                libc::signal(libc::SIGHUP, hangup);
                Ok(())
            });
        }
        let app = app.stdout(Stdio::null()).spawn().unwrap();
        let service = (0..1000).find_map(|_| {
            sleep(Duration::from_millis(10));
            fs::read_to_string(folder.join("pid")).ok()?.trim().parse().ok()
        });
        (app, service.expect("the service starts"))
    }

    fn send(signal: i32, app: &Child) {
        // SAFETY: a system call without pointers.
        assert_eq!(unsafe { libc::kill(app.id() as i32, signal) }, 0);
    }

    #[test]
    fn a_signal_ends_the_app_once_its_services_have_cleaned_up() {
        // The main thread may not get to quitting: it can hang, or wait for a dialog.
        let apps = [(libc::SIGTERM, "free", 7), (libc::SIGINT, "free", 7), (libc::SIGHUP, "stuck", 0)].map(|(signal, main, code)| {
            let folder = tempfile::tempdir().unwrap();
            let (app, service) = start(folder.path(), main, libc::SIG_DFL);
            send(signal, &app);
            (folder, app, service, signal, code)
        });
        sleep(Duration::from_millis(400));
        for (folder, mut app, service, signal, code) in apps {
            // Someone who doesn't want to wait.
            for again in [libc::SIGTERM, libc::SIGINT, libc::SIGHUP] {
                send(again, &app);
            }
            assert_eq!(app.wait().unwrap().code(), Some(code), "{signal}");
            assert_eq!(fs::read_to_string(folder.path().join("log")).unwrap_or_default(), "told\ncleaned up\n", "{signal}");
            assert!(!crate::process::is_running(service as u32), "{signal}");
        }
    }

    #[test]
    fn a_signal_that_was_ignored_stays_ignored() {
        // As under nohup, which is for programs that go on when the terminal closes.
        let folder = tempfile::tempdir().unwrap();
        let (mut app, _) = start(folder.path(), "free", libc::SIG_IGN);
        send(libc::SIGHUP, &app);
        sleep(Duration::from_millis(300));
        assert!(app.try_wait().unwrap().is_none() && !folder.path().join("log").exists());
        send(libc::SIGTERM, &app);
        assert_eq!(app.wait().unwrap().code(), Some(7));
    }
}
