//! `auxin`, the command line tool. It does nothing by itself: the running desktop app owns the
//! processes, ports and logs, and this asks it.

mod client;
mod error;
mod flow;
#[path = "../../src-tauri/src/no_proxy.rs"]
mod no_proxy;
mod open;
mod output;
mod run;
mod services;

use clap::{Parser, Subcommand};
use error::Error;
use std::ffi::OsString;
use std::process::ExitCode;

/// Start your services, read their logs, and run flows from the terminal.
///
/// Auxin has to be open: this asks the running app to do the work. Only `run` works without it.
#[derive(Parser)]
#[command(
    name = "auxin",
    bin_name = "auxin",
    version,
    after_help = "Exit codes: 0 it worked, 1 what you asked for failed, 2 it couldn't be tried (Auxin is closed, or a name or option is wrong)."
)]
struct Cli {
    #[command(subcommand)]
    command: Cmd,
}

#[derive(Subcommand)]
enum Cmd {
    /// Start a group or a service, and wait until it's ready
    Up {
        /// Group or service; every service of the open workspace if left out
        name: Option<String>,
    },
    /// Stop a group or a service
    Down {
        /// Group or service; if left out, everything Auxin started, in every workspace
        name: Option<String>,
    },
    /// Show the services of the open workspace and what they're doing
    Status {
        /// Print JSON for scripts
        #[arg(long)]
        json: bool,
    },
    /// Show what services have logged
    Logs {
        /// Group or service; every service of the open workspace if left out
        name: Option<String>,
        /// Keep showing new lines until Ctrl-C
        #[arg(short, long)]
        follow: bool,
        /// How many earlier lines to start with
        #[arg(short = 'n', long, value_name = "LINES", default_value_t = 100)]
        tail: u32,
    },
    /// Run a command here as one of your services, traced by Auxin
    ///
    /// The command keeps this terminal: its output, prompts and Ctrl-C work as usual. Auxin shows the
    /// service as running outside Auxin and receives its traces, through variables added to the command's
    /// environment. Variables already set in this terminal win. With Auxin closed, the command runs all
    /// the same. The exit code is the command's own.
    #[command(override_usage = "auxin run [--name <SERVICE>] -- <COMMAND>...")]
    Run {
        /// The service it is; without this, the current folder decides
        #[arg(long, value_name = "SERVICE")]
        name: Option<String>,
        /// The command and its arguments, as you would type them
        #[arg(required = true, trailing_var_arg = true)]
        command: Vec<OsString>,
    },
    /// Work with flows
    #[command(subcommand)]
    Flow(FlowCmd),
}

#[derive(Subcommand)]
enum FlowCmd {
    /// Run a flow, and show each request and what it led to
    ///
    /// It's the same run as in the app, which shows it too. Ctrl-C stops it. The exit code is 0 if every
    /// request passed its checks, 1 if one didn't, and 2 if the flow couldn't be run. With --wait it's
    /// also 1 if a worker failed for good, or was still busy after 2 minutes.
    Run {
        /// The flow's name
        name: String,
        /// Use this environment instead of the one picked in Auxin
        #[arg(long, value_name = "NAME")]
        env: Option<String>,
        /// Wait for the work the requests started, for example in a queue's worker, and fail if it did
        #[arg(long)]
        wait: bool,
        /// Print the saved record of the run as JSON, with secrets hidden
        #[arg(long)]
        json: bool,
    },
}

fn run(command: Cmd) -> Result<ExitCode, Error> {
    match command {
        Cmd::Up { name } => services::up(name.as_deref())?,
        Cmd::Down { name } => services::down(name.as_deref())?,
        Cmd::Status { json } => services::status(json)?,
        Cmd::Logs { name, follow, tail } => services::logs(name.as_deref(), follow, tail)?,
        // On Windows, exit codes don't fit an ExitCode.
        Cmd::Run { name, command } => std::process::exit(run::run(name.as_deref(), &command)?),
        Cmd::Flow(FlowCmd::Run { name, env, wait, json }) => {
            let passed = flow::run(&name, env.as_deref(), wait, json)?;
            return Ok(if passed { ExitCode::SUCCESS } else { ExitCode::FAILURE });
        }
    }
    Ok(ExitCode::SUCCESS)
}

fn main() -> ExitCode {
    run(Cli::parse().command).unwrap_or_else(|error| {
        error.report();
        ExitCode::from(error.exit_code())
    })
}
