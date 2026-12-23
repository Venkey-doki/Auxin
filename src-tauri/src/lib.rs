mod conns;
mod deps;
mod http;
mod langfuse_proxy;
mod netpolicy;
mod otel;
mod process;
mod scan;
mod steps;
mod topology;
mod workspace_files;

use process::{Manager, StartSpec};
use std::net::{SocketAddr, TcpStream};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Manager as _, RunEvent, State};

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

/// The services of the Compose project a command in `cwd` starts: how they are doing, and the ports they publish.
#[tauri::command]
async fn compose_containers(cwd: String, file: Option<String>, env: Vec<(String, String)>) -> Option<conns::Containers> {
    // The variables the service itself runs with: they can point at another Docker.
    let look = move || conns::compose_containers(std::path::Path::new(&cwd), file.as_deref(), &[process::shell_env().clone(), env].concat());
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
fn send_input(manager: State<'_, Arc<Manager>>, id: String, text: String) -> Result<(), String> {
    manager.send_input(&id, &text)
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

#[tauri::command]
fn otel_status(otel: State<'_, Arc<otel::OtelState>>) -> otel::Status {
    otel.status()
}

/// Spans of these traces plus the traces linked to or from them.
#[tauri::command]
fn otel_spans(otel: State<'_, Arc<otel::OtelState>>, trace_ids: Vec<String>) -> Vec<otel::Span> {
    otel.spans_for(&trace_ids)
}

/// A number that changes when `otel_spans` has something new for these traces. They are read several times
/// a second and can hold megabytes of prompts, so this is asked first.
#[tauri::command]
fn otel_revision(otel: State<'_, Arc<otel::OtelState>>, trace_ids: Vec<String>) -> u64 {
    otel.revision(&trace_ids)
}

/// The newest traces, summed up. Work a message led to is part of its sender's.
#[tauri::command]
fn otel_recent(otel: State<'_, Arc<otel::OtelState>>, limit: usize) -> Vec<otel::TraceSummary> {
    otel.recent(limit)
}

/// One trace summed up the same way, also when it isn't among the newest.
#[tauri::command]
fn otel_trace(otel: State<'_, Arc<otel::OtelState>>, trace_id: String) -> Option<otel::OneTrace> {
    otel.trace(&trace_id)
}

/// When each service's last spans arrived, by the name in its spans.
#[tauri::command]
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

#[tauri::command]
fn open_in_editor(path: String) -> Result<(), String> {
    let env = process::shell_env();
    let spawned = std::process::Command::new("code").arg(&path).env_clear().envs(env.iter().cloned()).spawn();
    if spawned.is_ok() {
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open").arg(&path).spawn().map(|_| ()).map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "macos"))]
    {
        spawned.map(|_| ()).map_err(|e| e.to_string())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            app.manage(Arc::new(Manager::new(app.handle().clone())));
            app.manage(Arc::new(http::HttpState::default()));
            app.manage(workspace_files::FileWatch::default());
            let traces = Arc::new(otel::OtelState::default());
            app.manage(traces.clone());
            app.manage(langfuse_proxy::Proxies::default());
            tauri::async_runtime::spawn(otel::run(traces));
            Ok(())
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
            otel_last_seen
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

    #[test]
    fn a_port_counts_as_open_only_while_something_listens() {
        // Services listen on either loopback address; a machine without IPv6 has just the first.
        for host in ["127.0.0.1:0", "[::1]:0"] {
            let Ok(listener) = std::net::TcpListener::bind(host) else { continue };
            let port = listener.local_addr().unwrap().port();
            assert!(tauri::async_runtime::block_on(check_port(port)), "{host} is listening");
            drop(listener);
            assert!(!tauri::async_runtime::block_on(check_port(port)), "{host} is closed");
        }
    }

    #[test]
    fn a_service_is_on_the_ports_its_own_process_listens_on() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let me = std::process::id();
        let ports = tauri::async_runtime::block_on(listening_ports(vec![me])).remove(&me).unwrap();
        // Windows has no lsof to ask.
        assert_eq!(ports.map(|p| p.contains(&port)), cfg!(unix).then_some(true));
        assert!(tauri::async_runtime::block_on(open_ports()).contains(&port));
    }

    #[test]
    fn a_folder_without_a_compose_file_has_no_containers_to_ask_about() {
        let folder = tempfile::tempdir().unwrap().path().to_string_lossy().into_owned();
        assert_eq!(tauri::async_runtime::block_on(compose_containers(folder, None, vec![])), None);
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
