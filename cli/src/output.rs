//! Writing to the terminal: colours only where they belong, and service output that can't
//! disturb what this tool prints around it.

use crate::error::Error;
use serde_json::Value;
use std::ffi::OsString;
use std::io::{self, IsTerminal, Stderr, Stdout, Write};

pub const RED: &str = "31";
pub const GREEN: &str = "32";
pub const YELLOW: &str = "33";
pub const DIM: &str = "2";

pub struct Out<W> {
    to: W,
    pub color: bool,
}

impl Out<Stdout> {
    pub fn stdout() -> Self {
        let to = io::stdout();
        Out { color: use_color(to.is_terminal(), |name| std::env::var_os(name)), to }
    }
}

impl Out<Stderr> {
    pub fn stderr() -> Self {
        let to = io::stderr();
        Out { color: use_color(to.is_terminal(), |name| std::env::var_os(name)), to }
    }
}

impl<W: Write> Out<W> {
    /// Prints a line at once, so whoever reads a pipe sees it when it happens. `println!` would
    /// panic when that reader has gone.
    pub fn line(&mut self, text: &str) -> Result<(), Error> {
        writeln!(self.to, "{text}").and_then(|()| self.to.flush()).map_err(Error::Output)
    }

    pub fn paint(&self, color: &str, text: &str) -> String {
        if self.color { format!("\u{1b}[{color}m{text}\u{1b}[0m") } else { text.to_string() }
    }
}

/// Colours are for terminals, and off when NO_COLOR is set (https://no-color.org).
fn use_color(terminal: bool, var: impl Fn(&str) -> Option<OsString>) -> bool {
    let set = |name| var(name).is_some_and(|value| !value.is_empty());
    let dumb = var("TERM").is_some_and(|term| term == "dumb");
    // The old Windows console shows colour codes as text. These terminals say who they are.
    let understood = !cfg!(windows) || set("WT_SESSION") || set("TERM_PROGRAM");
    terminal && understood && !dumb && !set("NO_COLOR")
}

/// The names in a JSON list, safe to print.
pub fn names(list: &Value) -> Vec<String> {
    list.as_array().into_iter().flatten().filter_map(Value::as_str).map(plain).collect()
}

/// One line of text without colours or control characters.
pub fn plain(text: &str) -> String {
    clean(text, false)
}

/// The same for text that may have several lines, such as an explanation.
pub fn plain_lines(text: &str) -> String {
    text.lines().map(plain).collect::<Vec<_>>().join("\n")
}

/// One line of a service's output without anything that moves the cursor, clears the screen or
/// talks to the terminal. Colours stay if `color` is on, and end with the line.
pub fn clean(text: &str, color: bool) -> String {
    let text = text.trim_end_matches('\r');
    // Progress bars redraw with \r; the app keeps only the final frame too.
    let text = text.rsplit('\r').next().unwrap_or(text);
    let mut out = String::with_capacity(text.len());
    let mut colored = false;
    let mut rest = text;
    while let Some(c) = rest.chars().next() {
        if c == '\u{1b}' {
            let (sequence, after) = rest.split_at(escape_length(rest));
            if color && is_color(sequence) {
                out.push_str(sequence);
                colored = true;
            }
            rest = after;
            continue;
        }
        if c == '\t' || !c.is_control() {
            out.push(c);
        }
        rest = &rest[c.len_utf8()..];
    }
    if colored {
        out.push_str("\u{1b}[0m");
    }
    out
}

fn is_color(sequence: &str) -> bool {
    let parameters = sequence.strip_prefix("\u{1b}[").and_then(|s| s.strip_suffix('m'));
    parameters.is_some_and(|p| p.bytes().all(|b| b.is_ascii_digit() || b == b';' || b == b':'))
}

/// How many bytes the escape sequence at the start of `text` takes. One that never ends takes
/// the rest of the line, as it would in a terminal.
fn escape_length(text: &str) -> usize {
    let bytes = text.as_bytes();
    let until = |start: usize, last: fn(u8) -> bool| bytes[start..].iter().position(|&b| last(b)).map_or(bytes.len(), |i| start + i + 1);
    match bytes.get(1) {
        Some(b'[') => until(2, |b| (0x40..=0x7e).contains(&b)),
        // Window titles, links and other strings, ended by BEL or by ESC \.
        Some(b']' | b'P' | b'X' | b'^' | b'_') => {
            let bell = text.find('\u{7}').map(|i| i + 1);
            let terminator = text[1..].find("\u{1b}\\").map(|i| i + 3);
            bell.into_iter().chain(terminator).min().unwrap_or(bytes.len())
        }
        // Two or more bytes, such as ESC c (reset) or ESC ( B (character set).
        Some(0x20..=0x7e) => until(1, |b| (0x30..=0x7e).contains(&b)),
        _ => 1,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_colours_survive_cleaning() {
        for (raw, colored, bare) in [
            ("plain\ttext é 日本", "plain\ttext é 日本", "plain\ttext é 日本"),
            ("\u{1b}[1;38;5;208mhot\u{1b}[0m", "\u{1b}[1;38;5;208mhot\u{1b}[0m\u{1b}[0m", "hot"),
            ("\u{1b}[31mnever ended", "\u{1b}[31mnever ended\u{1b}[0m", "never ended"),
            ("\u{1b}[2J\u{1b}[H\u{1b}[?25lcleared", "cleared", "cleared"),
            // Asks the terminal to type an answer back, although it ends in an m.
            ("\u{1b}[>4mkeys", "keys", "keys"),
            ("\u{1b}]0;title\u{7}bell", "bell", "bell"),
            ("\u{1b}]8;;http://x\u{1b}\\link\u{1b}]8;;\u{1b}\\", "link", "link"),
            ("\u{1b}Pdevice\u{1b}\\ok", "ok", "ok"),
            ("\u{1b}(B\u{1b}7\u{1b}ckept", "kept", "kept"),
            ("10%\r50%\r100%\r", "100%", "100%"),
            ("a\u{8}b\u{0}c\u{7f}d\u{9b}2Je\nf", "abcd2Jef", "abcd2Jef"),
            // Cut off in the middle, or followed by something that is no escape at all.
            ("cut\u{1b}[3", "cut", "cut"),
            ("cut\u{1b}]0;never", "cut", "cut"),
            ("cut\u{1b}", "cut", "cut"),
            ("odd\u{1b}é", "oddé", "oddé"),
            ("odd\u{1b}[é", "odd", "odd"),
        ] {
            assert_eq!(clean(raw, true), colored, "{raw:?} in a terminal");
            assert_eq!(clean(raw, false), bare, "{raw:?} without colours");
        }
    }

    #[test]
    fn colour_needs_a_terminal_that_understands_it() {
        let with = |vars: &'static [(&str, &str)]| move |name: &str| vars.iter().find(|(n, _)| *n == name).map(|(_, v)| OsString::from(v));
        const NORMAL: &[(&str, &str)] = &[("TERM", "xterm"), ("WT_SESSION", "1")];
        assert!(use_color(true, with(NORMAL)));
        assert!(!use_color(false, with(NORMAL)));
        assert!(!use_color(true, with(&[("WT_SESSION", "1"), ("NO_COLOR", "1")])));
        assert!(use_color(true, with(&[("WT_SESSION", "1"), ("NO_COLOR", "")])), "an empty NO_COLOR doesn't count");
        assert!(!use_color(true, with(&[("WT_SESSION", "1"), ("TERM", "dumb")])));
        assert_eq!(use_color(true, with(&[])), !cfg!(windows), "the old Windows console shows codes as text");
    }
}
