//! `auxin flow run`: runs a flow in the app and shows how each of its requests went.

use crate::client::{nonsense, request};
use crate::error::Error;
use crate::output::{DIM, GREEN, Out, RED, YELLOW, plain, plain_lines};
use serde_json::{Value, json};
use std::io::{ErrorKind, Stdout};

/// Returns whether the flow passed.
pub fn run(name: &str, env: Option<&str>, wait: bool, as_json: bool) -> Result<bool, Error> {
    let mut args = json!({ "flow": name, "wait": wait });
    if let Some(env) = env {
        args["env"] = json!(env);
    }
    let mut out = Out::stdout();
    let mut result = request("flow.run", args, |event, data| {
        let lines = match event {
            _ if as_json => vec![],
            "step" => step(&out, data),
            "journey" => journey(&out, data),
            _ => vec![],
        };
        for line in lines {
            // Hanging up would stop the flow halfway, so a reader that leaves (`| head -1`) only
            // misses the rest.
            let _ = out.line(&line);
        }
        Ok(())
    })?;
    let passed = result["passed"].as_bool().ok_or_else(nonsense)?;
    let record = result["record"].take();
    let last = if as_json {
        serde_json::to_string_pretty(&record).map_err(|_| nonsense())?
    } else {
        let flow = plain(record["flow"].as_str().unwrap_or(name));
        format!("\n{}", if passed { out.paint(GREEN, &format!("{flow} passed.")) } else { out.paint(RED, &format!("{flow} failed.")) })
    };
    match out.line(&last) {
        // The exit code still says how it went.
        Err(Error::Output(e)) if e.kind() == ErrorKind::BrokenPipe => {}
        written => written?,
    }
    Ok(passed)
}

/// A request that has ended, and why if it failed.
fn step(out: &Out<Stdout>, data: &Value) -> Vec<String> {
    let mark = match data["state"].as_str() {
        Some("passed") => out.paint(GREEN, "✓"),
        Some("failed" | "error") => out.paint(RED, "✗"),
        _ => out.paint(DIM, "-"),
    };
    let mut line = format!("{mark} {}", text(&data["name"]));
    if let Some(status) = data["status"].as_u64() {
        line += &format!("  {status}");
    }
    if let Some(ms) = data["ms"].as_f64() {
        line += &format!("  {ms:.0} ms");
    }
    if let Some(state @ ("skipped" | "cancelled")) = data["state"].as_str() {
        line += &format!("  {state}");
    }
    let why = plain_lines(data["error"].as_str().unwrap_or_default());
    [line].into_iter().chain(why.lines().map(|line| format!("    {line}"))).collect()
}

/// What one request led to, under its name.
fn journey(out: &Out<Stdout>, data: &Value) -> Vec<String> {
    let lines = data["lines"].as_array().map(Vec::as_slice).unwrap_or_default();
    let width = lines.iter().map(|line| text(&line["service"]).chars().count()).max().unwrap_or(0);
    let heading = format!("\n{}", text(&data["step"]));
    let rows = lines.iter().map(|line| {
        let (waiting, failed, ms) = (line["kind"] == "wait", line["ok"] == false, line["ms"].as_f64());
        let (color, mark) = if waiting {
            (DIM, "⋯")
        } else if failed {
            (RED, "✗")
        } else if ms.is_none() {
            (YELLOW, "●")
        } else {
            (GREEN, "✓")
        };
        let mut row = format!("  {} {:<width$}  {}", out.paint(color, mark), text(&line["service"]), text(&line["text"]));
        match ms {
            // The text of a wait has its time already.
            _ if waiting => {}
            Some(ms) => row += &format!("  {ms:.0} ms"),
            None => row += "  still running",
        }
        // The text only says what was tried: "saved in postgres".
        if failed {
            row += "  failed";
        }
        row
    });
    [heading].into_iter().chain(rows).collect()
}

fn text(value: &Value) -> String {
    plain(value.as_str().unwrap_or_default())
}
