//! What can go wrong, and what scripts see of it.

use crate::output::{Out, RED, names, plain, plain_lines};
use serde_json::Value;
use std::io;

#[derive(Debug)]
pub enum Error {
    /// Nothing is listening: the app is closed.
    NotRunning,
    /// Something broke between this tool and the app. The text is the whole message.
    Broken(String),
    /// The app answered "no".
    Refused(Refusal),
    /// Our own output failed.
    Output(io::Error),
}

#[derive(Debug)]
pub struct Refusal {
    pub code: String,
    pub message: String,
    pub suggestions: Value,
    pub data: Value,
}

impl From<&Value> for Refusal {
    fn from(error: &Value) -> Self {
        let text = |key: &str| error[key].as_str().unwrap_or_default().to_string();
        Refusal { code: text("code"), message: text("message"), suggestions: error["suggestions"].clone(), data: error["data"].clone() }
    }
}

impl Error {
    /// The app can't be talked to because it's still opening.
    pub fn is_opening(&self) -> bool {
        matches!(self, Error::NotRunning) || matches!(self, Error::Refused(r) if r.code == "not_ready")
    }

    /// 1: what was asked for failed. 2: it couldn't be tried.
    pub fn exit_code(&self) -> u8 {
        match self {
            Error::Refused(r) if r.code == "start_failed" || r.code == "cancelled" => 1,
            // `auxin logs | head` closes our output once it has seen enough.
            Error::Output(e) if e.kind() == io::ErrorKind::BrokenPipe => 0,
            _ => 2,
        }
    }

    /// Explains the error on stderr, unless it's only a reader that left.
    pub fn report(&self) {
        if self.exit_code() == 0 {
            return;
        }
        let mut out = Out::stderr();
        let label = out.paint(RED, "error:");
        // With stderr gone too, there is nobody left to tell.
        let _ = out.line(&format!("{label} {}", self.lines().join("\n")));
    }

    fn lines(&self) -> Vec<String> {
        match self {
            Error::NotRunning => vec!["Auxin isn't running. Open the app and try again.".into()],
            Error::Broken(message) => vec![message.clone()],
            Error::Output(e) => vec![format!("Can't write the output: {e}")],
            Error::Refused(r) => {
                let mut lines = vec![match (r.data["service"].as_str(), r.data["why"].as_str()) {
                    (Some(service), Some(why)) => format!("{} didn't start: {}", plain(service), plain_lines(why)),
                    _ => plain_lines(&r.message),
                }];
                let similar = names(&r.suggestions);
                if !similar.is_empty() {
                    lines.push(format!("Did you mean: {}?", similar.join(", ")));
                }
                let not_started = names(&r.data["notStarted"]);
                if !not_started.is_empty() {
                    lines.push(format!("Not started: {}", not_started.join(", ")));
                }
                lines
            }
        }
    }
}
