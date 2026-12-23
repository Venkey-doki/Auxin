//! `auxin`, the command line tool. It does nothing by itself: the running desktop app owns the
//! processes, ports and logs, and this asks it.

mod client;
mod error;
mod open;
mod output;
mod run;
mod services;

use clap::{Parser, Subcommand};
use error::Error;
use std::ffi::OsString;
use std::process::ExitCode;

/// Start your services, read their logs and check on them from the terminal.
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
        /// Group or service; everything if left out
        name: Option<String>,
    },
    /// Stop a group or a service
    Down {
        /// Group or service; everything if left out
        name: Option<String>,
    },
    /// Show the services and what they're doing
    Status {
        /// Print JSON for scripts
        #[arg(long)]
        json: bool,
    },
    /// Show what services have logged
    Logs {
        /// Group or service; everything if left out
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
}

fn run(command: Cmd) -> Result<ExitCode, Error> {
    match command {
        Cmd::Up { name } => services::up(name.as_deref())?,
        Cmd::Down { name } => services::down(name.as_deref())?,
        Cmd::Status { json } => services::status(json)?,
        Cmd::Logs { name, follow, tail } => services::logs(name.as_deref(), follow, tail)?,
        // On Windows, exit codes don't fit an ExitCode.
        Cmd::Run { name, command } => std::process::exit(run::run(name.as_deref(), &command)?),
    }
    Ok(ExitCode::SUCCESS)
}

fn main() -> ExitCode {
    run(Cli::parse().command).unwrap_or_else(|error| {
        error.report();
        ExitCode::from(error.exit_code())
    })
}
