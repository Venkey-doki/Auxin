//! `auxin up`, `down`, `status` and `logs`.

use crate::client::{nonsense, request};
use crate::error::Error;
use crate::open;
use crate::output::{DIM, GREEN, Out, RED, YELLOW, clean, names, plain};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::io::Stdout;
use std::time::{SystemTime, UNIX_EPOCH};

/// No name means every service: for `down` those of every workspace, else those of the open one.
fn target_args(target: Option<&str>) -> Value {
    target.map_or(json!({}), |target| json!({ "target": target }))
}

pub fn up(target: Option<&str>) -> Result<(), Error> {
    let mut out = Out::stdout();
    let mut start = || {
        request("up", target_args(target), |event, data| {
            // Hanging up would cancel the start, so a reader that leaves (`| head -1`) only
            // misses the rest of the progress.
            let text = |field: &str| plain(data[field].as_str().unwrap_or_default());
            let _ = match event {
                "stage" => out.line(&stage(data)),
                "ready" => out.line(&format!("  {} {} is ready", out.paint(GREEN, "✓"), text("service"))),
                "doubt" => out.line(&format!("  {} {} may not be ready: {}", out.paint(YELLOW, "!"), text("service"), text("why"))),
                _ => Ok(()),
            };
            Ok(())
        })
    };
    let result = match start() {
        Err(Error::NotRunning) => {
            open::offer()?;
            start()?
        }
        other => other?,
    };
    let in_doubt = names(&result["inDoubt"]);
    let ready = match names(&result["services"]).len().saturating_sub(in_doubt.len()) {
        0 if in_doubt.is_empty() => "Nothing to start.".into(),
        0 => return out.line(&format!("{} may not be ready.", in_doubt.join(", "))),
        1 => "1 service is ready.".into(),
        n => format!("{n} services are ready."),
    };
    out.line(&match &in_doubt[..] {
        [] => ready,
        [one] => format!("{ready} This one may not be: {one}."),
        several => format!("{ready} These may not be: {}.", several.join(", ")),
    })
}

fn stage(data: &Value) -> String {
    let services = names(&data["services"]).join(", ");
    match (data["stage"].as_u64(), data["of"].as_u64()) {
        (Some(stage), Some(of)) if of > 1 => format!("Starting {stage} of {of}: {services}"),
        _ => format!("Starting {services}"),
    }
}

pub fn down(target: Option<&str>) -> Result<(), Error> {
    let result = request("down", target_args(target), |_, _| Ok(()))?;
    let stopped = names(&result["services"]);
    Out::stdout().line(&if stopped.is_empty() { "Nothing was running.".into() } else { format!("Stopped {}.", stopped.join(", ")) })
}

/// What `status --json` prints. Scripts rely on these names, on their order and on every one
/// being there, whatever the app leaves out or adds.
#[derive(Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct Status {
    workspace: Option<Workspace>,
    groups: Vec<Group>,
    services: Vec<Service>,
    also_running: Vec<Unlisted>,
    otel: Otel,
}

#[derive(Deserialize, Serialize)]
struct Workspace {
    name: String,
    root: String,
}

#[derive(Deserialize, Serialize)]
struct Group {
    id: String,
    name: String,
    services: Vec<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Service {
    id: String,
    name: String,
    status: String,
    port: Option<u16>,
    pid: Option<u32>,
    /// Milliseconds since 1970.
    started_at: Option<u64>,
    /// Started somewhere else, for example with `auxin run`.
    #[serde(default)]
    external: bool,
}

/// One that runs but isn't among the open workspace's services.
#[derive(Deserialize, Serialize)]
struct Unlisted {
    #[serde(flatten)]
    service: Service,
    /// Which one it is from. None if it's hidden in the open one, or its own was removed from Auxin.
    workspace: Option<String>,
}

/// Where the app receives traces.
#[derive(Deserialize, Serialize, Default)]
struct Otel {
    port: Option<u16>,
}

pub fn status(as_json: bool) -> Result<(), Error> {
    let result = request("status", json!({}), |_, _| Ok(()))?;
    let status: Status = serde_json::from_value(result).map_err(|_| nonsense())?;
    let mut out = Out::stdout();
    if as_json {
        return out.line(&serde_json::to_string_pretty(&status).map_err(|_| nonsense())?);
    }
    open_workspace(&status, &mut out)?;
    if status.also_running.is_empty() {
        return Ok(());
    }
    let others: Vec<String> = status.also_running.iter().map(unlisted).collect();
    out.line(&format!("\nAlso running: {}.", others.join(", ")))
}

/// Named as `auxin down` does. One that runs outside Auxin says so, as `down` leaves it alone.
fn unlisted(Unlisted { service, workspace }: &Unlisted) -> String {
    let from = workspace.as_ref().map(|workspace| format!("workspace {}", plain(workspace)));
    let outside = service.external.then(|| "outside Auxin".to_string());
    let notes: Vec<String> = from.into_iter().chain(outside).collect();
    plain(&service.name) + &if notes.is_empty() { String::new() } else { format!(" ({})", notes.join(", ")) }
}

fn open_workspace(status: &Status, out: &mut Out<Stdout>) -> Result<(), Error> {
    let Some(workspace) = &status.workspace else {
        return out.line("No workspace is open in Auxin.");
    };
    out.line(&format!("{}  {}\n", plain(&workspace.name), out.paint(DIM, &plain(&workspace.root))))?;
    if status.services.is_empty() {
        return out.line("No services found here.");
    }
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
    let rows: Vec<[String; 5]> = status.services.iter().map(|service| row(service, &status.groups, now)).collect();
    let header = ["SERVICE", "STATUS", "PORT", "UPTIME", "GROUPS"];
    let width: [usize; 5] = std::array::from_fn(|column| rows.iter().map(|row| row[column].chars().count()).chain([header[column].len()]).max().unwrap_or(0));
    let pad = |text: &str, column: usize| format!("{text:<0$}", width[column]);
    let heading: Vec<String> = (0..5).map(|column| pad(header[column], column)).collect();
    out.line(&out.paint(DIM, heading.join("  ").trim_end()))?;
    for (service, row) in status.services.iter().zip(&rows) {
        let mut cells: Vec<String> = (0..5).map(|column| pad(&row[column], column)).collect();
        // Colour only repeats what the word already says. Padding comes first: codes have no width.
        cells[1] = match service.status.as_str() {
            "running" => out.paint(GREEN, &cells[1]),
            "starting" | "stopping" => out.paint(YELLOW, &cells[1]),
            "crashed" => out.paint(RED, &cells[1]),
            _ => out.paint(DIM, &cells[1]),
        };
        out.line(cells.join("  ").trim_end())?;
    }
    Ok(())
}

fn row(service: &Service, groups: &[Group], now: u64) -> [String; 5] {
    let member_of: Vec<String> = groups.iter().filter(|group| group.services.contains(&service.name)).map(|group| plain(&group.name)).collect();
    let or_dash = |text: Option<String>| text.unwrap_or_else(|| "-".into());
    [
        plain(&service.name),
        plain(&service.status) + if service.external { " outside Auxin" } else { "" },
        or_dash(service.port.map(|port| port.to_string())),
        or_dash(service.started_at.map(|start| uptime(now.saturating_sub(start) / 1000))),
        or_dash(Some(member_of.join(", ")).filter(|groups| !groups.is_empty())),
    ]
}

/// As the app shows it.
fn uptime(seconds: u64) -> String {
    match seconds {
        0..60 => format!("{seconds}s"),
        60..3600 => format!("{}m {}s", seconds / 60, seconds % 60),
        _ => format!("{}h {}m", seconds / 3600, seconds / 60 % 60),
    }
}

pub fn logs(target: Option<&str>, follow: bool, tail: u32) -> Result<(), Error> {
    let mut args = target_args(target);
    args["follow"] = json!(follow);
    args["tail"] = json!(tail);
    let mut out = Out::stdout();
    let mut services: Vec<String> = Vec::new();
    let mut width = 0;
    request("logs", args, |event, data| {
        if event != "log" {
            return Ok(());
        }
        let service = plain(data["service"].as_str().unwrap_or_default());
        // Services are met one by one, so the column only ever grows.
        width = width.max(service.chars().count());
        let color = color_of(&service, &mut services);
        let prefix = out.paint(color, &format!("{service:<width$} |"));
        for text in data["text"].as_str().unwrap_or_default().split('\n') {
            let text = if data["stream"] == "system" { out.paint(DIM, &plain(text)) } else { clean(text, out.color) };
            out.line(&format!("{prefix} {text}"))?;
        }
        Ok(())
    })?;
    Ok(())
}

/// Each service keeps the colour it got when it first spoke. Red stays free for errors.
fn color_of(service: &str, seen: &mut Vec<String>) -> &'static str {
    const COLORS: [&str; 5] = ["36", "33", "35", "34", "32"];
    let index = seen.iter().position(|name| name == service).unwrap_or_else(|| {
        seen.push(service.to_string());
        seen.len() - 1
    });
    COLORS[index % COLORS.len()]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uptime_reads_like_the_app() {
        assert_eq!([0, 59, 60, 3599, 3600, 90_061].map(uptime), ["0s", "59s", "1m 0s", "59m 59s", "1h 0m", "25h 1m"]);
    }

    #[test]
    fn services_keep_their_colour() {
        let mut seen = Vec::new();
        let colors = ["web", "orders", "web", "auth", "orders"].map(|name| color_of(name, &mut seen));
        assert_eq!((colors[0], colors[1]), (colors[2], colors[4]));
        assert!(colors[0] != colors[1] && colors[1] != colors[3] && colors[0] != colors[3]);
        for name in ["a", "b", "c", "d"] {
            assert_ne!(color_of(name, &mut seen), "31");
        }
    }
}
