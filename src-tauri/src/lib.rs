mod conns;
mod control;
// Apart from control.rs, which the command line tool's tests include as well.
#[cfg(test)]
mod control_tests;
mod deps;
mod http;
mod install_cli;
#[cfg(windows)]
mod job;
mod langfuse_proxy;
mod netpolicy;
mod no_proxy;
mod otel;
mod process;
mod scan;
#[cfg(unix)]
mod signals;
mod steps;
mod topology;
mod workspace_files;

use control::Control;
use process::{Manager, StartSpec};
use std::ffi::OsString;
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Emitter as _, Manager as _, RunEvent, Runtime, State};
use tauri_plugin_dialog::{DialogExt as _, MessageDialogKind};

#[tauri::command]
async fn step_exec(app: AppHandle, state: State<'_, Arc<http::HttpState>>, req: steps::StepRequest) -> Result<steps::StepResult, String> {
    let temp = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("responses");
    steps::exec(state.inner().clone(), req, temp).await
}

/// Cancels an in-flight step of any kind by its id.
#[tauri::command]
fn step_cancel(id: String) -> bool {
    // An id with nothing running is a step still on its way: stop it when it arrives.
    steps::INFLIGHT.cancel(&id, true)
}

#[tauri::command]
fn http_drop_jar(state: State<'_, Arc<http::HttpState>>, id: String) {
    state.drop_jar(&id);
}

#[tauri::command]
async fn auxin_list(root: String) -> Vec<workspace_files::AuxinFile> {
    tauri::async_runtime::spawn_blocking(move || workspace_files::list(&root)).await.unwrap_or_default()
}

#[tauri::command]
fn auxin_write(root: String, path: String, text: String) -> Result<(), String> {
    workspace_files::write(&root, &path, &text)
}

#[tauri::command]
fn auxin_delete(root: String, path: String) -> Result<(), String> {
    workspace_files::delete(&root, &path)
}

#[tauri::command]
fn auxin_watch(app: AppHandle, watch: State<'_, workspace_files::FileWatch>, root: String) -> Result<(), String> {
    watch.watch(app, &root)
}

#[tauri::command]
fn file_preview(path: String) -> Result<(String, u64), String> {
    workspace_files::preview(&path, 64 * 1024)
}

#[tauri::command]
fn auxin_list_dir(root: String, path: String) -> Result<Vec<String>, String> {
    workspace_files::list_dir(&root, &path)
}

#[tauri::command]
fn auxin_read(root: String, path: String) -> Result<String, String> {
    workspace_files::read(&root, &path)
}

#[tauri::command]
async fn discover_topology(root: String, services: Vec<topology::ServiceRef>, code_scan: bool) -> topology::Discovery {
    tauri::async_runtime::spawn_blocking(move || topology::discover(std::path::Path::new(&root), &services, code_scan)).await.unwrap_or_default()
}

#[tauri::command]
async fn sample_connections(groups: Vec<(String, u32)>, port_owner: std::collections::HashMap<u16, String>) -> Vec<(String, String)> {
    tauri::async_runtime::spawn_blocking(move || conns::sample_connections(&groups, &port_owner)).await.unwrap_or_default()
}

/// The TCP ports that the services with these process ids listen on; null where that can't be told.
#[tauri::command]
async fn listening_ports(pids: Vec<u32>) -> std::collections::HashMap<u32, Option<Vec<u16>>> {
    tauri::async_runtime::spawn_blocking(move || conns::listening_ports(&pids)).await.unwrap_or_default()
}

/// Every TCP port that something on this machine listens on.
#[tauri::command]
async fn open_ports() -> Vec<u16> {
    tauri::async_runtime::spawn_blocking(conns::open_ports).await.unwrap_or_default()
}

/// The containers a Compose command in `cwd` is about: how they are doing, and the ports they publish.
#[tauri::command]
async fn compose_containers(cwd: String, command: Vec<String>, services: Vec<String>, env: Vec<(String, String)>) -> Option<conns::Containers> {
    // The variables the service itself runs with: they can point at another Docker.
    let look = move || conns::compose_containers(Path::new(&cwd), &command, &services, &[process::shell_env().clone(), env].concat());
    tauri::async_runtime::spawn_blocking(look).await.ok().flatten()
}

/// The containers of any project that run, by name and id.
#[tauri::command]
async fn running_containers(docker: Vec<String>, env: Vec<(String, String)>) -> Option<conns::Containers> {
    let look = move || conns::running_containers(&docker, &[process::shell_env().clone(), env].concat());
    tauri::async_runtime::spawn_blocking(look).await.ok().flatten()
}

/// The project of a container, and the ports it's meant to have.
#[tauri::command]
async fn inspect_container(docker: Vec<String>, name: String, env: Vec<(String, String)>) -> Option<conns::Facts> {
    let look = move || conns::inspect_container(&docker, &name, &[process::shell_env().clone(), env].concat());
    tauri::async_runtime::spawn_blocking(look).await.ok().flatten()
}

fn scan_folder(path: &std::path::Path) -> Vec<scan::DetectedService> {
    let mut found = scan::scan(path);
    scan::add_shell_langfuse(&mut found, || process::shell_env());
    found
}

#[tauri::command]
async fn scan_workspace(root: String) -> Result<Vec<scan::DetectedService>, String> {
    let path = PathBuf::from(&root);
    if !path.is_dir() {
        return Err(format!("Folder not found: {root}"));
    }
    tauri::async_runtime::spawn_blocking(move || scan_folder(&path)).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn inspect_folder(path: String) -> Option<scan::DetectedService> {
    let path = PathBuf::from(path);
    tauri::async_runtime::spawn_blocking(move || scan_folder(&path).into_iter().find(|s| std::path::Path::new(&s.path) == path)).await.ok().flatten()
}

#[tauri::command]
async fn start_service(manager: State<'_, Arc<Manager>>, spec: StartSpec) -> Result<u32, String> {
    let manager = manager.inner().clone();
    tauri::async_runtime::spawn_blocking(move || manager.start(spec)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
fn stop_service(manager: State<'_, Arc<Manager>>, id: String) -> Result<(), String> {
    manager.stop(&id)
}

#[tauri::command]
async fn send_input<R: Runtime>(app: AppHandle<R>, id: String, text: String) -> Result<(), String> {
    app.state::<Arc<Manager<R>>>().send_input(&id, &text).await
}

#[tauri::command]
fn running_services(manager: State<'_, Arc<Manager>>) -> Vec<(String, u32)> {
    manager.running()
}

/// The local port that passes a service's requests on to its own Langfuse and shows the traces among them.
#[tauri::command]
async fn langfuse_proxy(proxies: State<'_, langfuse_proxy::Proxies>, otel: State<'_, Arc<otel::OtelState>>, upstream: String) -> Result<u16, String> {
    proxies.port_for(&upstream, otel.inner())
}

/// Like the other `otel_` commands, off the main thread: a full store takes a while to read, and they wait for each other.
#[tauri::command(async)]
fn otel_status(otel: State<'_, Arc<otel::OtelState>>) -> otel::Status {
    otel.status()
}

/// Spans of these traces plus the traces linked to or from them.
#[tauri::command(async)]
fn otel_spans(otel: State<'_, Arc<otel::OtelState>>, trace_ids: Vec<String>) -> Vec<otel::Span> {
    otel.spans_for(&trace_ids)
}

/// A number that changes when `otel_spans` has something new for these traces. They are read several times
/// a second and can hold megabytes of prompts, so this is asked first.
#[tauri::command(async)]
fn otel_revision(otel: State<'_, Arc<otel::OtelState>>, trace_ids: Vec<String>) -> u64 {
    otel.revision(&trace_ids)
}

/// The newest traces, summed up. Work a message led to is part of its sender's.
#[tauri::command(async)]
fn otel_recent(otel: State<'_, Arc<otel::OtelState>>, limit: usize) -> Vec<otel::TraceSummary> {
    otel.recent(limit)
}

/// One trace summed up the same way, also when it isn't among the newest.
#[tauri::command(async)]
fn otel_trace(otel: State<'_, Arc<otel::OtelState>>, trace_id: String) -> Option<otel::OneTrace> {
    otel.trace(&trace_id)
}

/// When each service's last spans arrived, by the name in its spans.
#[tauri::command(async)]
fn otel_last_seen(otel: State<'_, Arc<otel::OtelState>>) -> std::collections::HashMap<String, f64> {
    otel.last_seen()
}

/// Off the main thread: Windows takes the whole timeout to report a closed port, and a group start asks often.
#[tauri::command]
async fn check_port(port: u16) -> bool {
    tauri::async_runtime::spawn_blocking(move || port_open(port)).await.unwrap_or_default()
}

fn port_open(port: u16) -> bool {
    ["127.0.0.1", "::1"].iter().any(|host| {
        let addr: SocketAddr = format!("{}:{port}", if host.contains(':') { format!("[{host}]") } else { host.to_string() }).parse().unwrap();
        TcpStream::connect_timeout(&addr, Duration::from_millis(300)).is_ok()
    })
}

/// Where the `auxin` command finds this app: `chosen` is AUXIN_SOCKET, which the command reads too.
fn control_address(chosen: Option<OsString>, config_folder: &Path, identifier: &str) -> PathBuf {
    match chosen.filter(|address| !address.is_empty()) {
        Some(address) => address.into(),
        None if cfg!(windows) => format!(r"\\.\pipe\{identifier}").into(),
        None => config_folder.join("auxin.sock"),
    }
}

fn listen_for_commands<R: Runtime>(app: &AppHandle<R>, address: PathBuf) {
    let window = app.clone();
    let control = Control::new(move |event, payload| drop(window.emit(event, payload)));
    app.manage(control.clone());
    tauri::async_runtime::spawn(control.run(address));
}

/// The window can answer the `auxin` command from now on. Returns why the command can't reach it, if so.
#[tauri::command]
fn control_ready(control: State<'_, Arc<Control>>) -> Option<String> {
    control.window_ready()
}

/// The window starts on a request; false if it's no longer wanted.
#[tauri::command]
fn control_take(control: State<'_, Arc<Control>>, call: u64) -> bool {
    control.take(call)
}

/// Replies to a request; the result comes `last`. Returns false once nobody reads them.
#[tauri::command]
async fn control_reply(
    control: State<'_, Arc<Control>>,
    call: u64,
    replies: Vec<serde_json::Map<String, serde_json::Value>>,
    last: bool,
) -> Result<bool, String> {
    Ok(control.reply(call, replies, last).await)
}

/// Puts the `auxin` command into ~/.local/bin and says how that went. On macOS it's in the app's menu, and everywhere
/// in the command palette.
#[tauri::command]
fn install_cli(app: AppHandle) {
    // Asking the shell for its PATH can take seconds, and this is the main thread.
    std::thread::spawn(move || {
        let done = app.path().home_dir().map_err(|e| e.to_string()).and_then(|home| install_cli_in(&app, &home));
        let (title, text, kind) = match done {
            Ok(text) => ("Command line tool installed", text, MessageDialogKind::Info),
            Err(why) => ("Couldn't install the command line tool", why, MessageDialogKind::Error),
        };
        app.dialog().message(text).title(title).kind(kind).show(|_| {});
    });
}

fn install_cli_in<R: Runtime>(app: &AppHandle<R>, home: &Path) -> Result<String, String> {
    let own = std::env::current_exe().map_err(|e| e.to_string())?;
    let data = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    // Read again: the user may have just added the folder, as this told them to.
    let env = process::read_shell_env();
    let path = env.iter().find(|(name, _)| name.eq_ignore_ascii_case("PATH")).map_or("", |(_, value)| value);
    install_cli::install(&own, &data, home, path.as_ref())
}

/// The menu every Mac app has, with the command line tool in the app's own menu, below About.
#[cfg(target_os = "macos")]
fn add_menu(app: &AppHandle) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
    const INSTALL: &str = "install-cli";
    let menu = Menu::default(app)?;
    if let Some(own) = menu.items()?.first().and_then(|item| item.as_submenu()) {
        let install = MenuItem::with_id(app, INSTALL, "Install command line tool", true, None::<&str>)?;
        own.insert_items(&[&install, &PredefinedMenuItem::separator(app)?], 2)?;
    }
    app.set_menu(menu)?;
    app.on_menu_event(|app, event| {
        if event.id() == INSTALL {
            install_cli(app.clone());
        }
    });
    Ok(())
}

/// The app identifier before `io.github.venkey-doki.auxin`. The config folder is named
/// after the identifier, so settings saved under the old one are copied over once.
const OLD_IDENTIFIER: &str = "com.auxin.app";

fn config_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join("auxin.json");
    adopt_old_config(&path);
    Ok(path)
}

/// Copies `auxin.json` from the old identifier's folder (a sibling of the new one on
/// every OS) when there's no config yet. A copy, so an older Auxin still finds its own.
fn adopt_old_config(path: &std::path::Path) {
    if path.exists() {
        return;
    }
    let Some(old) = path.parent().and_then(|d| d.parent()).map(|p| p.join(OLD_IDENTIFIER).join("auxin.json")) else { return };
    let tmp = path.with_extension("json.tmp");
    if std::fs::copy(&old, &tmp).is_ok() {
        let _ = std::fs::rename(&tmp, path);
    }
}

#[tauri::command]
fn load_config(app: AppHandle) -> Result<Option<String>, String> {
    let path = config_path(&app)?;
    Ok(std::fs::read_to_string(path).ok())
}

#[tauri::command]
fn save_config(app: AppHandle, json: String) -> Result<(), String> {
    let path = config_path(&app)?;
    // Write-then-rename so a crash mid-save never corrupts the config.
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, json).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

/// VS Code's command. On Windows it's a script, and without the extension only programs are found.
fn vs_code(folder: &str, env: &[(String, String)]) -> std::process::Command {
    let mut code = std::process::Command::new(if cfg!(windows) { "code.cmd" } else { "code" });
    process::without_window(&mut code).arg(folder).env_clear().envs(env.iter().cloned());
    code
}

#[tauri::command]
fn open_in_editor(path: String) -> Result<(), String> {
    open_in_code(&path, process::shell_env(), |folder| tauri_plugin_opener::open_path(folder, None::<&str>).map_err(|e| e.to_string()))
}

/// Opens a folder in VS Code, or without that in what the system opens folders with, such as Finder.
fn open_in_code(folder: &str, env: &[(String, String)], open: impl FnOnce(&str) -> Result<(), String>) -> Result<(), String> {
    if vs_code(folder, env).spawn().is_ok() { Ok(()) } else { open(folder) }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(windows)]
    if job::only_interrupts() {
        return;
    }
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            app.manage(Arc::new(Manager::new(app.handle().clone())));
            #[cfg(unix)]
            signals::quit_on_signals(app.handle().clone(), |app| app.exit(0))?;
            app.manage(Arc::new(http::HttpState::default()));
            app.manage(workspace_files::FileWatch::default());
            let traces = Arc::new(otel::OtelState::default());
            app.manage(traces.clone());
            app.manage(langfuse_proxy::Proxies::default());
            tauri::async_runtime::spawn(otel::run(traces));
            if let Ok(folder) = app.path().app_config_dir() {
                listen_for_commands(app.handle(), control_address(std::env::var_os("AUXIN_SOCKET"), &folder, &app.config().identifier));
            }
            #[cfg(target_os = "macos")]
            add_menu(app.handle())?;
            Ok(())
        })
        .on_page_load(|webview, page| {
            // A page that starts to load knows nothing of what the one before it was doing.
            if let (PageLoadEvent::Started, Some(control)) = (page.event(), webview.try_state::<Arc<Control>>()) {
                control.window_left();
            }
        })
        .invoke_handler(tauri::generate_handler![
            scan_workspace,
            inspect_folder,
            start_service,
            stop_service,
            send_input,
            running_services,
            check_port,
            listening_ports,
            open_ports,
            compose_containers,
            running_containers,
            inspect_container,
            load_config,
            save_config,
            open_in_editor,
            step_exec,
            step_cancel,
            http_drop_jar,
            auxin_list,
            auxin_write,
            auxin_delete,
            auxin_watch,
            file_preview,
            auxin_list_dir,
            auxin_read,
            discover_topology,
            sample_connections,
            langfuse_proxy,
            otel_status,
            otel_spans,
            otel_revision,
            otel_recent,
            otel_trace,
            otel_last_seen,
            control_ready,
            control_take,
            control_reply,
            install_cli
        ])
        .build(tauri::generate_context!())
        .expect("error while building Auxin");

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            // Never leave orphaned services behind.
            handle.state::<Arc<Manager>>().shutdown_all();
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_from_the_old_identifier_are_copied_once() {
        let base = tempfile::tempdir().unwrap();
        let old = base.path().join(OLD_IDENTIFIER);
        std::fs::create_dir_all(&old).unwrap();
        std::fs::write(old.join("auxin.json"), r#"{"version":1}"#).unwrap();
        let new_dir = base.path().join("io.github.venkey-doki.auxin");
        std::fs::create_dir_all(&new_dir).unwrap();
        let path = new_dir.join("auxin.json");

        adopt_old_config(&path);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), r#"{"version":1}"#);
        assert!(old.join("auxin.json").exists(), "the old file stays for older versions");

        // Once there's a config of its own, the old one is never copied over it.
        std::fs::write(&path, r#"{"version":1,"newer":true}"#).unwrap();
        adopt_old_config(&path);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), r#"{"version":1,"newer":true}"#);
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_opens_in_vs_code_or_else_where_the_system_opens_folders() {
        let bin = tempfile::tempdir().unwrap();
        let env = [("PATH".to_string(), format!("{}:/usr/bin:/bin", bin.path().display()))];
        let mut elsewhere = vec![];
        let mut open = |folder: &str| {
            open_in_code(folder, &env, |folder| {
                elsewhere.push(folder.to_string());
                Ok(())
            })
        };
        open("/w/before").unwrap();

        let opened = bin.path().join("opened");
        conns::tests::make_program(&bin.path().join("code"), &format!("printf %s \"$1\" > '{0}.part' && mv '{0}.part' '{0}'", opened.display()));
        open("/w/my shop").unwrap();
        let seen = (0..500).find_map(|_| {
            std::thread::sleep(Duration::from_millis(10));
            std::fs::read_to_string(&opened).ok()
        });
        assert_eq!((seen.as_deref(), &elsewhere[..]), (Some("/w/my shop"), &["/w/before".to_string()][..]));
    }

    #[cfg(windows)]
    #[test]
    fn vs_codes_command_is_found_on_windows() {
        let bin = tempfile::tempdir().unwrap();
        std::fs::write(bin.path().join("code.cmd"), "@echo %1> \"%~dp0opened\"\r\n").unwrap();
        let path = ("PATH".to_string(), bin.path().to_string_lossy().into_owned());
        assert!(vs_code(r"C:\w\my shop", &[process::shell_env().clone(), vec![path]].concat()).status().unwrap().success());
        assert_eq!(std::fs::read_to_string(bin.path().join("opened")).unwrap().trim(), r#""C:\w\my shop""#);
    }

    #[test]
    fn a_port_counts_as_open_only_while_something_listens() {
        // Services listen on either loopback address; a machine without IPv6 has just the first.
        for host in ["127.0.0.1:0", "[::1]:0"] {
            let closes = |_| {
                let Ok(listener) = std::net::TcpListener::bind(host) else { return true };
                let port = listener.local_addr().unwrap().port();
                assert!(tauri::async_runtime::block_on(check_port(port)), "{host} is listening");
                drop(listener);
                !tauri::async_runtime::block_on(check_port(port))
            };
            // Another program can take the number, on either address, as soon as it is free. Not ten times in a row.
            assert!((0..10).any(closes), "{host} is closed");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_service_is_on_the_ports_its_own_process_listens_on() {
        use conns::tests::real::{Service, free_port, serve, soon};
        let port = free_port();
        // Not this test's own process: whatever other tests start is part of that.
        let service = Service::start(&mut serve(port, &[]));
        assert_eq!(soon(&service), [port]);
        let ports = tauri::async_runtime::block_on(listening_ports(vec![service.group()]));
        assert_eq!(ports, std::collections::HashMap::from([(service.group(), Some(vec![port]))]));
        assert!(tauri::async_runtime::block_on(open_ports()).contains(&port));
    }

    #[cfg(windows)]
    #[test]
    fn the_ports_of_a_service_are_not_known_on_windows() {
        assert_eq!(tauri::async_runtime::block_on(listening_ports(vec![1])), std::collections::HashMap::from([(1, None)]));
    }

    #[test]
    fn a_folder_without_a_compose_file_has_no_containers_to_ask_about() {
        let folder = tempfile::tempdir().unwrap();
        let ask = |cwd: &Path| compose_containers(cwd.to_string_lossy().into_owned(), vec!["docker".into(), "compose".into()], vec![], vec![]);
        assert_eq!(tauri::async_runtime::block_on(ask(folder.path())), None);
        assert_eq!(tauri::async_runtime::block_on(running_containers(vec!["auxin-no-such-program".into()], vec![])), None);
        assert_eq!(tauri::async_runtime::block_on(inspect_container(vec!["auxin-no-such-program".into()], "db".into(), vec![])), None);
    }

    #[test]
    fn the_command_line_tool_finds_the_app_at_the_agreed_address() {
        let at = |chosen: Option<&str>| control_address(chosen.map(Into::into), Path::new("/config/id"), "id");
        assert_eq!(at(None), Path::new(if cfg!(windows) { r"\\.\pipe\id" } else { "/config/id/auxin.sock" }));
        assert_eq!(at(Some("")), at(None));
        assert_eq!(at(Some("/tmp/s")), Path::new("/tmp/s"));
    }

    #[test]
    fn a_build_without_the_command_line_tool_says_so() {
        let app = tauri::test::mock_builder().build(tauri::test::mock_context(tauri::test::noop_assets())).unwrap();
        let home = tempfile::tempdir().unwrap();
        // There is none next to this test's own program.
        let error = install_cli_in(app.handle(), home.path()).unwrap_err();
        assert!(error.starts_with("This build of Auxin comes without it."), "{error}");
        assert_eq!(std::fs::read_dir(home.path()).unwrap().count(), 0);
    }

    /// A command as the window sends it.
    fn command(cmd: &str, args: serde_json::Value) -> tauri::webview::InvokeRequest {
        tauri::webview::InvokeRequest {
            cmd: cmd.into(),
            callback: tauri::ipc::CallbackFn(0),
            error: tauri::ipc::CallbackFn(1),
            url: if cfg!(windows) { "http://tauri.localhost" } else { "tauri://localhost" }.parse().unwrap(),
            body: args.into(),
            headers: Default::default(),
            invoke_key: tauri::test::INVOKE_KEY.into(),
        }
    }

    #[test]
    fn the_window_does_not_wait_for_a_service_to_read_its_input() {
        use std::sync::mpsc::channel;
        use tauri::{ipc::InvokeResponse, test};

        let app = test::mock_builder().invoke_handler(tauri::generate_handler![send_input]).build(test::mock_context(test::noop_assets())).unwrap();
        let manager = Arc::new(Manager::new(app.handle().clone()));
        app.manage(manager.clone());
        let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default()).build().unwrap();
        // One that never reads, for 3 s if the window waits for it.
        let command_line = if cfg!(windows) { "ping -n 4 127.0.0.1" } else { "exec sleep 3" };
        let cwd = std::env::temp_dir().to_string_lossy().into();
        manager.start(StartSpec { id: "s".into(), command: command_line.into(), cwd, ..Default::default() }).unwrap();

        let (answer, answered) = channel();
        let responder = move |_, _, response, _, _| answer.send(matches!(response, InvokeResponse::Ok(_))).unwrap();
        // More than a pipe holds.
        let args = serde_json::json!({ "id": "s", "text": ".".repeat(200_000) });
        window.as_ref().clone().on_message(command("send_input", args), Box::new(responder));
        assert!(answered.recv_timeout(Duration::from_millis(500)).is_err(), "it kept the window waiting");
        manager.stop("s").unwrap();
        assert!(!answered.recv_timeout(Duration::from_secs(10)).unwrap(), "it was never read");
    }

    #[test]
    fn the_window_does_not_wait_for_traces() {
        use serde_json::json;
        use std::sync::mpsc::channel;
        use tauri::{ipc::InvokeResponse, test};

        let otel = Arc::new(otel::OtelState::default());
        let app = test::mock_builder()
            .manage(otel.clone())
            .invoke_handler(tauri::generate_handler![otel_status, otel_spans, otel_revision, otel_recent, otel_trace, otel_last_seen])
            .build(test::mock_context(test::noop_assets()))
            .unwrap();
        let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default()).build().unwrap();
        for (cmd, args) in [
            ("otel_status", json!({})),
            ("otel_spans", json!({ "traceIds": [] })),
            ("otel_revision", json!({ "traceIds": [] })),
            ("otel_recent", json!({ "limit": 100 })),
            ("otel_trace", json!({ "traceId": "" })),
            ("otel_last_seen", json!({})),
        ] {
            // Something else is reading or adding spans, for 2 s if the window waits for it.
            let (otel, (held, is_held), (release, released)) = (otel.clone(), channel(), channel::<()>());
            let busy = std::thread::spawn(move || {
                let _held = otel.hold();
                held.send(()).unwrap();
                let _ = released.recv_timeout(Duration::from_secs(2));
            });
            is_held.recv().unwrap();
            let (answer, answered) = channel();
            let responder = move |_, _, response, _, _| answer.send(matches!(response, InvokeResponse::Ok(_))).unwrap();
            window.as_ref().clone().on_message(command(cmd, args), Box::new(responder));
            assert!(answered.try_recv().is_err(), "{cmd} kept the window waiting");
            release.send(()).unwrap();
            assert!(answered.recv_timeout(Duration::from_secs(10)).unwrap(), "{cmd}");
            busy.join().unwrap();
        }
    }

    #[cfg(unix)]
    #[test]
    fn the_window_gets_a_request_as_an_event_and_answers_with_commands() {
        use serde_json::{Value, json};
        use std::io::{BufRead, BufReader, Write};
        use tauri::{Listener as _, test};

        let dir = tempfile::tempdir().unwrap();
        let address = dir.path().join("s");
        let app = test::mock_builder()
            .invoke_handler(tauri::generate_handler![control_ready, control_take, control_reply])
            .build(test::mock_context(test::noop_assets()))
            .unwrap();
        listen_for_commands(app.handle(), address.clone());
        let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default()).build().unwrap();
        let invoke = |cmd: &str, args: Value| -> Value { test::get_ipc_response(&window, command(cmd, args)).unwrap().deserialize().unwrap() };
        let (tell, told) = std::sync::mpsc::channel();
        app.listen(control::REQUEST, move |event| tell.send(event.payload().to_string()).unwrap());
        assert_eq!(invoke("control_ready", json!({})), Value::Null);

        let mut client = (0..500)
            .find_map(|_| std::os::unix::net::UnixStream::connect(&address).map_err(|_| std::thread::sleep(Duration::from_millis(10))).ok())
            .expect("the app listens");
        client.write_all(b"{\"v\":1,\"id\":\"a\",\"cmd\":\"status\"}\n").unwrap();
        let request: Value = serde_json::from_str(&told.recv_timeout(Duration::from_secs(10)).unwrap()).unwrap();
        assert_eq!(request, json!({ "call": 1, "cmd": "status", "args": {} }));
        assert_eq!(invoke("control_take", json!({ "call": 1 })), true);
        assert_eq!(invoke("control_reply", json!({ "call": 1, "replies": [{ "ok": true, "result": {} }], "last": true })), true);
        assert_eq!(invoke("control_take", json!({ "call": 1 })), false);
        let mut reply = String::new();
        BufReader::new(client).read_line(&mut reply).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&reply).unwrap(), json!({ "id": "a", "ok": true, "result": {} }));
    }

    #[test]
    fn no_old_settings_means_a_fresh_start() {
        let base = tempfile::tempdir().unwrap();
        let path = base.path().join("io.github.venkey-doki.auxin/auxin.json");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        adopt_old_config(&path);
        assert!(!path.exists());
    }
}
