//! What Windows has in place of a process group and its signals: a job, which holds on to all that a service starts,
//! also when what started it is gone, and a Ctrl-C to the console that these processes share.

use crate::process::without_window;
use std::collections::HashMap;
use std::ffi::c_void;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::process::{Child, Command};
use std::ptr::{null, null_mut};
use std::sync::{LazyLock, Mutex};

#[link(name = "kernel32")]
unsafe extern "system" {
    fn CreateJobObjectW(security: *const c_void, name: *const u16) -> *mut c_void;
    fn AssignProcessToJobObject(job: *mut c_void, process: *mut c_void) -> i32;
    fn QueryInformationJobObject(job: *mut c_void, class: i32, info: *mut c_void, size: u32, used: *mut u32) -> i32;
    fn TerminateJobObject(job: *mut c_void, exit_code: u32) -> i32;
    fn FreeConsole() -> i32;
    fn AttachConsole(process: u32) -> i32;
    fn GenerateConsoleCtrlEvent(event: u32, group: u32) -> i32;
}

/// By the process id of the service, which is that of its first process.
static JOBS: LazyLock<Mutex<HashMap<u32, OwnedHandle>>> = LazyLock::new(Mutex::default);

/// Keeps hold of a service that was started just now, and of all that it will start.
pub fn hold(service: &Child) {
    let mut jobs = JOBS.lock().unwrap();
    jobs.retain(|_, job| has_processes(job));
    // SAFETY: a job without a name, and handles that are open. The job's is ours alone.
    unsafe {
        let job = CreateJobObjectW(null(), null());
        if job.is_null() {
            return;
        }
        let job = OwnedHandle::from_raw_handle(job);
        // It hasn't had the time to start anything yet. This fails if it has ended already.
        AssignProcessToJobObject(job.as_raw_handle(), service.as_raw_handle());
        jobs.insert(service.id(), job);
    }
}

fn has_processes(job: &OwnedHandle) -> bool {
    const BASIC_ACCOUNTING: i32 = 1;
    // JOBOBJECT_BASIC_ACCOUNTING_INFORMATION: four times, then four numbers of 4 bytes. The third is that of the processes
    // that run.
    let mut info = [0u64; 6];
    // SAFETY: `info` is as large as the system expects, and outlives the call.
    let asked = unsafe { QueryInformationJobObject(job.as_raw_handle(), BASIC_ACCOUNTING, info.as_mut_ptr().cast(), size_of_val(&info) as u32, null_mut()) };
    asked != 0 && info[5] as u32 > 0
}

/// The ids of the processes in a job, or of the first ones if there are very many.
fn processes(job: &OwnedHandle) -> Vec<u32> {
    const PROCESS_IDS: i32 = 3;
    /// JOBOBJECT_BASIC_PROCESS_ID_LIST
    #[repr(C)]
    struct ProcessIds {
        in_job: u32,
        listed: u32,
        ids: [usize; 64],
    }
    let mut info = ProcessIds { in_job: 0, listed: 0, ids: [0; 64] };
    // SAFETY: the size is that of `info`, which outlives the call.
    unsafe { QueryInformationJobObject(job.as_raw_handle(), PROCESS_IDS, (&raw mut info).cast(), size_of_val(&info) as u32, null_mut()) };
    info.ids.iter().take(info.listed as usize).map(|&id| id as u32).collect()
}

/// Whether any of the processes a service started is left.
pub fn remains(service: u32) -> bool {
    JOBS.lock().unwrap().get(&service).is_some_and(has_processes)
}

/// Ends every process of a service.
pub fn kill(service: u32) {
    if let Some(job) = JOBS.lock().unwrap().get(&service) {
        // SAFETY: the handle is open.
        unsafe { TerminateJobObject(job.as_raw_handle(), 1) };
    }
}

/// Has Auxin's program send a Ctrl-C to the console of the first of these processes that has one, and do nothing else.
const INTERRUPT: &str = "AUXIN_INTERRUPT";

/// Sends a service a Ctrl-C. That takes another process: one can only send it to the console it has itself, and gets it
/// too. (`taskkill` without /F asks windows to close, and a service has none.)
pub fn interrupt(service: u32) {
    let Ok(auxin) = std::env::current_exe() else { return };
    // Its first process may have ended and left others running there.
    let others = JOBS.lock().unwrap().get(&service).map(processes).unwrap_or_default();
    let ids: Vec<String> = [service].iter().chain(&others).map(u32::to_string).collect();
    let mut helper = Command::new(auxin);
    // In a test, that program is the tests.
    #[cfg(test)]
    helper.args(["--exact", "job::tests::sends_a_ctrl_c_when_asked"]).stdout(std::process::Stdio::null());
    let _ = without_window(&mut helper).env(INTERRUPT, ids.join(" ")).spawn();
}

/// Whether this program was only started to send a Ctrl-C, which is done then.
pub fn only_interrupts() -> bool {
    const CTRL_C: u32 = 0;
    const EVERYONE: u32 = 0;
    let Ok(ids) = std::env::var(INTERRUPT) else { return false };
    // SAFETY: system calls without pointers.
    unsafe {
        FreeConsole();
        if ids.split(' ').filter_map(|id| id.parse().ok()).any(|id| AttachConsole(id) != 0) {
            GenerateConsoleCtrlEvent(CTRL_C, EVERYONE);
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::process::is_running;
    use std::io::{BufRead, BufReader};
    use std::os::windows::process::CommandExt;
    use std::process::Stdio;
    use std::time::Duration;

    /// Not a test by itself: `interrupt` starts it.
    #[test]
    fn sends_a_ctrl_c_when_asked() {
        only_interrupts();
    }

    /// Not a test by itself: the one below starts it.
    #[test]
    fn says_its_id_and_waits() {
        if std::env::var("AUXIN_TEST_WAITS").is_ok() {
            println!("id {}", std::process::id());
            std::thread::sleep(Duration::from_secs(60));
        }
    }

    #[test]
    fn a_job_ends_what_its_first_process_has_left_behind() {
        let me = std::env::current_exe().unwrap();
        let mut cmd = Command::new("cmd");
        cmd.raw_arg(format!("/D /S /C \"start /b \"\" \"{}\" --exact job::tests::says_its_id_and_waits --nocapture\"", me.display()));
        let mut first = without_window(&mut cmd).env("AUXIN_TEST_WAITS", "1").stdout(Stdio::piped()).spawn().unwrap();
        hold(&first);
        let mut lines = BufReader::new(first.stdout.take().unwrap()).lines();
        let left: u32 = lines.find_map(|line| line.unwrap().strip_prefix("id ")?.parse().ok()).unwrap();
        first.wait().unwrap();
        // Another service starts, for which Auxin lets go of the jobs that are over.
        let mut other = without_window(Command::new("cmd").args(["/D", "/C", "exit"])).spawn().unwrap();
        hold(&other);
        other.wait().unwrap();
        assert!(is_running(left));

        kill(other.id());
        assert!(is_running(left), "that was another service's");
        assert!(remains(first.id()) && !remains(other.id()));
        kill(first.id());
        assert!((0..100).any(|_| {
            std::thread::sleep(Duration::from_millis(50));
            !is_running(left)
        }));
        hold(&other);
        assert!(!JOBS.lock().unwrap().contains_key(&first.id()));
    }
}
