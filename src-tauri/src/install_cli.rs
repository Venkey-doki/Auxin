//! Puts the `auxin` command where a terminal finds it: ~/.local/bin/auxin leads to the command line
//! tool that comes with the app, so an update of the app updates the command too.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::{env, fs, io};

/// The tool next to the app's own program, which is called `auxin` itself.
const TOOL: &str = if cfg!(windows) { "auxin-cli.exe" } else { "auxin-cli" };
const COMMAND: &str = if cfg!(windows) { "auxin.cmd" } else { "auxin" };

/// Makes the command and returns what to tell the user: how to go on, or why it couldn't be done. `own` is the
/// app's program, `data` a folder of the app's, and `path` the PATH of the user's terminal.
pub fn install(own: &Path, data: &Path, home: &Path, path: &OsStr) -> Result<String, String> {
    let tool = find_tool(own, data)?;
    let folder = home.join(".local").join("bin");
    let command = folder.join(COMMAND);
    if fs::symlink_metadata(&command).is_ok() && !leads_to_tool(&command) {
        return Err(format!("{} already exists and isn't Auxin's, so it was left alone. Move or rename it, then try again.", command.display()));
    }
    make(&tool, &command, &folder).map_err(|e| format!("Can't write {}: {e}", command.display()))?;

    // Another `auxin` can come first. On Linux that may be the app itself, in /usr/bin.
    let names: &[&str] = if cfg!(windows) { &["auxin.exe", "auxin.bat", "auxin.cmd"] } else { &["auxin"] };
    let first = env::split_paths(path).find(|folder| names.iter().any(|name| folder.join(name).is_file()));
    let problem = match first {
        Some(first) if same(&first, &folder) => return Ok("Open a new terminal and type auxin.".into()),
        Some(first) => format!("typing auxin starts the one in {}. {} has to come before that on your PATH.", first.display(), folder.display()),
        None => format!("your terminal won't find it, because {} isn't on your PATH.", folder.display()),
    };
    let fix = if cfg!(windows) {
        "Search for \"Edit environment variables for your account\" in the Start menu, and add the folder to Path there."
    } else {
        let example = if cfg!(target_os = "macos") { "~/.zshrc" } else { "~/.bashrc" };
        &format!("Add this line at the end of your shell's startup file, for example {example}:\n\nexport PATH=\"$HOME/.local/bin:$PATH\"")
    };
    Ok(format!("It's installed, but {problem}\n\n{fix}\n\nThen open a new terminal and type auxin."))
}

fn same(a: &Path, b: &Path) -> bool {
    a.canonicalize().is_ok_and(|a| b.canonicalize().is_ok_and(|b| a == b))
}

/// The tool that came with this app, at a path that stays.
#[cfg_attr(not(target_os = "linux"), allow(unused_variables))]
fn find_tool(own: &Path, data: &Path) -> Result<PathBuf, String> {
    let tool = own.with_file_name(TOOL);
    if !tool.is_file() {
        return Err("This build of Auxin comes without it. \"npm run build:app\" makes one that has it.".into());
    }
    #[cfg(target_os = "macos")]
    if on_read_only_volume(&tool) {
        return Err("Auxin is running from a disk image or a temporary copy. Move it to the Applications folder, open it there, then try again.".into());
    }
    #[cfg(target_os = "linux")]
    if env::var_os("APPIMAGE").is_some() {
        return copy_out(&tool, data).map_err(|e| format!("Can't copy it to {}: {e}", data.display()));
    }
    Ok(tool)
}

/// Where macOS runs an app from a disk image, or a downloaded one that wasn't moved yet. Both are gone later.
#[cfg(target_os = "macos")]
fn on_read_only_volume(file: &Path) -> bool {
    use std::os::unix::ffi::OsStrExt;
    let Ok(file) = std::ffi::CString::new(file.as_os_str().as_bytes()) else { return false };
    // SAFETY: `file` ends in a zero byte, and `volume` is a plain C struct, valid as zeroes, for the call to fill in.
    unsafe {
        let mut volume: libc::statvfs = std::mem::zeroed();
        libc::statvfs(file.as_ptr(), &mut volume) == 0 && volume.f_flag & libc::ST_RDONLY != 0
    }
}

/// The files of an AppImage are only there while it runs, somewhere else each time.
#[cfg(target_os = "linux")]
fn copy_out(tool: &Path, data: &Path) -> io::Result<PathBuf> {
    let copy = data.join(TOOL);
    fs::create_dir_all(data)?;
    // One that is running can't be written to, only replaced.
    remove(&copy)?;
    fs::copy(tool, &copy)?;
    Ok(copy)
}

fn make(tool: &Path, command: &Path, folder: &Path) -> io::Result<()> {
    fs::create_dir_all(folder)?;
    remove(command)?;
    link(tool, command)
}

fn remove(file: &Path) -> io::Result<()> {
    fs::remove_file(file).or_else(|e| if e.kind() == io::ErrorKind::NotFound { Ok(()) } else { Err(e) })
}

/// Also when the app it belonged to has moved since.
#[cfg(unix)]
fn leads_to_tool(command: &Path) -> bool {
    fs::read_link(command).is_ok_and(|tool| tool.file_name() == Some(OsStr::new(TOOL)))
}

#[cfg(unix)]
fn link(tool: &Path, command: &Path) -> io::Result<()> {
    std::os::unix::fs::symlink(tool, command)
}

#[cfg(windows)]
fn leads_to_tool(command: &Path) -> bool {
    fs::read_to_string(command).is_ok_and(|script| script.contains(TOOL))
}

/// Links need special rights on Windows, so there it's a script, like the commands npm installs.
#[cfg(windows)]
fn link(tool: &Path, command: &Path) -> io::Result<()> {
    fs::write(command, script(tool, env::var_os("LOCALAPPDATA").as_deref()))
}

/// In a script, a % by itself would begin the name of a variable.
#[cfg(any(windows, test))]
fn literal(path: &Path) -> String {
    path.display().to_string().replace('%', "%%")
}

#[cfg(any(windows, test))]
fn script(tool: &Path, local: Option<&OsStr>) -> String {
    // Scripts are read in an old code page, where the user's name may turn into something else.
    let tool = match local.and_then(|local| tool.strip_prefix(local).ok()) {
        Some(rest) => format!("%LOCALAPPDATA%\\{}", literal(rest)),
        None => literal(tool),
    };
    format!("@\"{tool}\" %*\r\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Computer {
        base: tempfile::TempDir,
    }

    impl Computer {
        /// Auxin is installed, and nothing else is.
        fn new() -> Computer {
            let computer = Computer { base: tempfile::tempdir().unwrap() };
            computer.add("app/auxin");
            computer.add(&format!("app/{TOOL}"));
            computer
        }

        fn at(&self, path: &str) -> PathBuf {
            // As `install` sees the folders: macOS's temporary folder is behind a link.
            self.base.path().canonicalize().unwrap().join(path)
        }

        fn add(&self, path: &str) {
            fs::create_dir_all(self.at(path).parent().unwrap()).unwrap();
            fs::write(self.at(path), "someone's").unwrap();
        }

        fn command(&self) -> PathBuf {
            self.at("home/.local/bin").join(COMMAND)
        }

        /// Installs from the app in this folder, for a terminal with these folders on its PATH.
        fn install_from(&self, app: &str, path: &[&str]) -> Result<String, String> {
            let path = env::join_paths(path.iter().map(|folder| self.at(folder))).unwrap();
            install(&self.at(app).join("auxin"), &self.at("data"), &self.at("home"), &path)
        }

        fn install(&self, path: &[&str]) -> Result<String, String> {
            self.install_from("app", path)
        }

        fn is_installed_from(&self, app: &str) -> bool {
            let tool = self.at(app).join(TOOL);
            if cfg!(windows) {
                fs::read_to_string(self.command()).unwrap() == script(&tool, env::var_os("LOCALAPPDATA").as_deref())
            } else {
                self.command().canonicalize().unwrap() == tool
            }
        }
    }

    #[test]
    fn the_command_leads_to_the_tool_in_the_app() {
        let computer = Computer::new();
        let said = computer.install(&["usr/bin", "home/.local/bin"]).unwrap();
        assert!(computer.is_installed_from("app"));
        assert_eq!(said, "Open a new terminal and type auxin.");
    }

    #[test]
    fn installing_again_follows_an_app_that_has_moved() {
        let computer = Computer::new();
        computer.install(&[]).unwrap();
        fs::rename(computer.at("app"), computer.at("elsewhere")).unwrap();
        for _ in 0..2 {
            computer.install_from("elsewhere", &[]).unwrap();
            assert!(computer.is_installed_from("elsewhere"));
        }
    }

    #[test]
    fn another_programs_file_is_never_overwritten() {
        let computer = Computer::new();
        let command = computer.command();
        computer.add(&format!("home/.local/bin/{COMMAND}"));
        let error = computer.install(&[]).unwrap_err();
        assert!(error.starts_with(&format!("{} already exists and isn't Auxin's", command.display())), "{error}");
        assert_eq!(fs::read_to_string(&command).unwrap(), "someone's");

        fs::remove_file(&command).unwrap();
        fs::create_dir(&command).unwrap();
        assert!(computer.install(&[]).unwrap_err().contains("isn't Auxin's"));
        assert!(command.is_dir());
    }

    #[cfg(unix)]
    #[test]
    fn another_programs_link_is_never_overwritten() {
        let computer = Computer::new();
        computer.add("other/auxin");
        fs::create_dir_all(computer.command().parent().unwrap()).unwrap();
        // The second leads nowhere, as after its program was removed.
        for target in ["other/auxin", "gone/auxin"] {
            let _ = fs::remove_file(computer.command());
            std::os::unix::fs::symlink(computer.at(target), computer.command()).unwrap();
            assert!(computer.install(&[]).unwrap_err().contains("isn't Auxin's"), "{target}");
            assert_eq!(fs::read_link(computer.command()).unwrap(), computer.at(target));
        }
    }

    #[test]
    fn it_says_when_a_terminal_will_not_find_the_command() {
        let computer = Computer::new();
        let folder = computer.at("home/.local/bin").display().to_string();
        let said = computer.install(&["usr/bin"]).unwrap();
        assert!(said.starts_with(&format!("It's installed, but your terminal won't find it, because {folder} isn't on your PATH.")), "{said}");
        assert_eq!(said.contains("export PATH=\"$HOME/.local/bin:$PATH\""), !cfg!(windows), "{said}");
        // The one of the shell that people have there unless they chose another.
        assert_eq!(said.contains("for example ~/.bashrc:"), cfg!(target_os = "linux"), "{said}");
    }

    #[test]
    fn it_says_when_another_auxin_comes_first() {
        let computer = Computer::new();
        let other = if cfg!(windows) { "usr/bin/auxin.exe" } else { "usr/bin/auxin" };
        computer.add(other);
        let said = computer.install(&["usr/bin", "home/.local/bin"]).unwrap();
        assert!(said.contains(&format!("typing auxin starts the one in {}.", computer.at("usr/bin").display())), "{said}");
        assert_eq!(computer.install(&["home/.local/bin", "usr/bin"]).unwrap(), "Open a new terminal and type auxin.");
    }

    #[test]
    fn a_build_without_the_tool_says_so_and_changes_nothing() {
        let computer = Computer::new();
        fs::remove_file(computer.at("app").join(TOOL)).unwrap();
        assert!(computer.install(&[]).unwrap_err().contains("comes without it"));
        assert!(!computer.at("home").exists());
    }

    #[test]
    fn a_folder_that_cannot_be_made_is_reported() {
        let computer = Computer::new();
        computer.add("home/.local");
        let error = computer.install(&[]).unwrap_err();
        assert!(error.starts_with(&format!("Can't write {}: ", computer.command().display())), "{error}");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn an_app_that_will_not_stay_where_it_is_has_to_be_moved_first() {
        // The system's own volume is the one that is sure to be read-only.
        assert!(on_read_only_volume(Path::new("/bin/ls")));
        assert!(!on_read_only_volume(&Computer::new().at("app")));
        assert!(!on_read_only_volume(Path::new("/nowhere")));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn the_tool_of_an_appimage_is_copied_to_a_place_that_stays() {
        let computer = Computer::new();
        for _ in 0..2 {
            let copy = copy_out(&computer.at("app").join(TOOL), &computer.at("data")).unwrap();
            assert_eq!(copy, computer.at("data").join(TOOL));
            assert_eq!(fs::read_to_string(&copy).unwrap(), "someone's");
        }
    }

    #[test]
    fn the_windows_script_passes_everything_on_and_spells_no_user_names() {
        let local = Some(OsStr::new("/Users/Zoë/Local"));
        assert_eq!(script(Path::new("/Users/Zoë/Local/Auxin.exe"), local), "@\"%LOCALAPPDATA%\\Auxin.exe\" %*\r\n");
        assert_eq!(script(Path::new("/Programs/Auxin.exe"), local), "@\"/Programs/Auxin.exe\" %*\r\n");
        // One % would begin a variable's name.
        assert_eq!(script(Path::new("/100% Apps/Auxin.exe"), None), "@\"/100%% Apps/Auxin.exe\" %*\r\n");
    }

    #[cfg(windows)]
    #[test]
    fn the_command_runs_the_tool_and_gives_its_exit_code() {
        let base = tempfile::tempdir().unwrap();
        let app = base.path().join("100% Apps");
        fs::create_dir(&app).unwrap();
        // In place of the tool, a program that is sure to be there.
        fs::copy(env::var_os("ComSpec").unwrap(), app.join(TOOL)).unwrap();
        install(&app.join("auxin.exe"), base.path(), base.path(), OsStr::new("")).unwrap();
        let command = base.path().join(".local").join("bin").join(COMMAND);
        let ran = std::process::Command::new(command).args(["/d", "/c", "exit 7"]).status().unwrap();
        assert_eq!(ran.code(), Some(7));
    }
}
