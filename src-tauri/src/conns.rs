//! What the services' processes have open, asked of the system: which ports they listen on, and
//! (sampled with `lsof` during a flow) which TCP connections they hold to each other.

use crate::process::without_window;
use std::collections::{BTreeSet, HashMap};
use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::Duration;

/// `groups`: (alias, process-group id). `port_owner`: listening port → alias.
/// Returns (from_alias, to_alias) pairs, deduplicated, sorted.
#[cfg(unix)]
pub fn sample_connections(groups: &[(String, u32)], port_owner: &HashMap<u16, String>) -> Vec<(String, String)> {
    if groups.is_empty() || port_owner.is_empty() {
        return Vec::new();
    }
    let pgids = join(groups.iter().map(|(_, g)| g));
    match run("lsof", &["-nP", "-a", "-iTCP", "-sTCP:ESTABLISHED", "-g", &pgids, "-F", "pgn"]) {
        Some((_, out)) => parse_lsof(&out, groups, port_owner),
        None => Vec::new(),
    }
}

// TODO: Windows support (Get-NetTCPConnection / netstat).
#[cfg(not(unix))]
pub fn sample_connections(_groups: &[(String, u32)], _port_owner: &HashMap<u16, String>) -> Vec<(String, String)> {
    Vec::new()
}

/// Every process with its parent, group and command line. One `-o` each, as some read `pid=,ppid=` as a heading.
#[cfg(unix)]
const PS: &[&str] = &["-A", "-ww", "-o", "pid=", "-o", "ppid=", "-o", "pgid=", "-o", "args="];

/// The TCP ports each service listens on, by its first process: its process group, and everything started
/// from it, as watchers such as air, cargo-watch and turbo put the server in a group of its own. None where
/// that can't be told.
#[cfg(unix)]
pub fn listening_ports(services: &[u32]) -> HashMap<u32, Option<Vec<u16>>> {
    let look = || {
        let (_, ps) = run("ps", PS)?;
        let (members, unseen) = parse_ps(&ps, services);
        if members.is_empty() {
            return Some((HashMap::new(), unseen));
        }
        let (_, out) = run("lsof", &["-nP", "-a", "-iTCP", "-sTCP:LISTEN", "-p", &join(members.keys()), "-F", "pn"])?;
        Some((parse_listeners(&out, &members), unseen))
    };
    let known = look();
    let of = |pid: &u32| known.as_ref().filter(|(_, unseen)| !unseen.contains(pid)).map(|(ports, _)| ports.get(pid).cloned().unwrap_or_default());
    services.iter().map(|pid| (*pid, of(pid))).collect()
}

#[cfg(not(unix))]
pub fn listening_ports(services: &[u32]) -> HashMap<u32, Option<Vec<u16>>> {
    services.iter().map(|pid| (*pid, None)).collect()
}

/// Every TCP port that something on this machine listens on, whoever that is, as far as we may see it. None at
/// all when it can't be told.
pub fn open_ports() -> Vec<u16> {
    if cfg!(target_os = "linux") {
        let table = |name: &str| std::fs::read_to_string(format!("/proc/net/{name}")).unwrap_or_default();
        return parse_proc_net(&(table("tcp") + &table("tcp6")));
    }
    if cfg!(windows) {
        return run("netstat", &["-an"]).map(|(_, out)| parse_netstat(&out)).unwrap_or_default();
    }
    // Not netstat here: macOS 27 has it print nothing for programs like ours.
    let listed = run("lsof", &["-nP", "-iTCP", "-sTCP:LISTEN", "-F", "n"]);
    listed.map(|(_, out)| out.lines().filter_map(listed_port).collect()).unwrap_or_default()
}

/// How a service of a Compose project is doing, the best first.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Up,
    /// Finished with code 0.
    Done,
    /// Any other, such as one that has only just started, keeps crashing or has failed.
    Down,
}

/// A service of a Compose project. If it has several containers, the state is that of the best one.
#[derive(Debug, PartialEq, serde::Serialize)]
pub struct Container {
    state: State,
    /// What it publishes: (on this machine, inside the container). None for one that runs on this machine's own
    /// network, as Docker doesn't know its ports.
    ports: Option<Vec<(u16, u16)>>,
    /// The Compose project it's of, if any.
    project: Option<String>,
}

pub type Containers = HashMap<String, Container>;

/// The containers that a Compose command in `cwd` is about, by service. `command` is what comes before its "up", so
/// Compose goes by the same Docker, project and files. None when it can't say; one too old to leave out the
/// containers of a project's other files can't either.
pub fn compose_containers(cwd: &Path, command: &[String], services: &[String], env: &[(String, String)]) -> Option<Containers> {
    let (program, options) = command.split_first()?;
    let mut ask = Command::new(program);
    ask.args(options).args(["ps", "-a", "--orphans=false", "--format", COMPOSE_ROW]);
    // By name, those of a profile are found too.
    ask.args(services).current_dir(cwd).envs(env.iter().cloned());
    list(&mut ask)
}

/// The containers that run, whatever project they are of, by name and id: another project can have one of the same name.
/// `docker` is what a Compose command has before "compose": `docker --context dev`. None when Docker can't say.
pub fn running_containers(docker: &[String], env: &[(String, String)]) -> Option<Containers> {
    let (program, options) = docker.split_first()?;
    let mut ask = Command::new(program);
    ask.args(options).args(["ps", "--format", DOCKER_ROW]).envs(env.iter().cloned());
    list(&mut ask)
}

/// What Docker knows of a container, whether it runs or not.
#[derive(Debug, PartialEq, serde::Serialize)]
pub struct Facts {
    /// The Compose project it's of, if any.
    project: Option<String>,
    /// The ports on this machine it's meant to publish. When one is taken, Docker may start it without.
    wants: Vec<u16>,
}

/// The facts about the container with this name. `docker` is as for `running_containers`. None when it isn't there, or
/// Docker can't say. One at a time, as Docker Desktop takes 3 s for each that runs without a port it's meant to have.
pub fn inspect_container(docker: &[String], name: &str, env: &[(String, String)]) -> Option<Facts> {
    let (program, options) = docker.split_first()?;
    let mut ask = Command::new(program);
    ask.args(options).args(["container", "inspect", "--", name]).envs(env.iter().cloned());
    let (_, out) = ask_docker(&mut ask)?;
    let found: serde_json::Value = serde_json::from_str(&out).ok()?;
    // What's missing in there reads as null.
    let container = found.get(0)?;
    let project = container["Config"]["Labels"]["com.docker.compose.project"].as_str();
    let ports = container["HostConfig"]["PortBindings"].as_object().into_iter().flatten();
    let tcp = ports.filter(|(inside, _)| inside.ends_with("/tcp")).filter_map(|(_, outside)| outside.as_array()).flatten();
    // Empty for any free port, and "8080-8090" for any of a range: it doesn't miss a certain one then.
    let wants = tcp.filter_map(|port| port["HostPort"].as_str()?.parse().ok()).collect();
    Some(Facts { project: project.map(Into::into), wants })
}

/// Whether Docker could answer, and what it said. None if it didn't in time.
fn ask_docker(ask: &mut Command) -> Option<(bool, String)> {
    // The first call after Docker has been idle can take seconds.
    output(ask, Duration::from_secs(5))
}

/// Runs `ps`, whose rows are those of `COMPOSE_ROW` or `DOCKER_ROW`.
fn list(ask: &mut Command) -> Option<Containers> {
    let (ok, out) = ask_docker(ask)?;
    let mut found = Containers::new();
    for row in out.lines() {
        // Not those of "compose run".
        let [name, "False", status, network, ports, project] = row.split('\t').collect::<Vec<_>>()[..] else { continue };
        let state = state_from(status);
        let ports = (network != "host" || !status.starts_with("Up")).then(|| parse_published(ports));
        let all = found.entry(name.to_string()).or_insert_with(|| Container {
            state,
            ports: Some(vec![]),
            project: (!project.is_empty()).then(|| project.to_string()),
        });
        all.state = all.state.min(state);
        all.ports = all.ports.take().zip(ports).map(|(all, more)| [all, more].concat());
    }
    ok.then_some(found)
}

/// From what `docker ps` says: `Up 3 minutes (healthy)`, `Restarting (1) 5 seconds ago`, `Exited (0) 2 hours ago`.
/// One that keeps crashing runs again and again for a moment, so running only counts after 2 s.
fn state_from(status: &str) -> State {
    let brief = ["Up Less than a second", "Up 1 second"].iter().any(|s| status.starts_with(s));
    match status {
        s if s.starts_with("Exited (0)") => State::Done,
        s if s.starts_with("Up") && !brief && !s.ends_with("(Paused)") => State::Up,
        _ => State::Down,
    }
}

const COMPOSE_ROW: &str =
    "{{.Service}}\t{{.Label \"com.docker.compose.oneoff\"}}\t{{.Status}}\t{{.Networks}}\t{{.Ports}}\t{{.Label \"com.docker.compose.project\"}}";
const DOCKER_ROW: &str = "{{.Names}} {{.ID}}\tFalse\t{{.Status}}\t{{.Networks}}\t{{.Ports}}\t{{.Label \"com.docker.compose.project\"}}";

const TIMEOUT: Duration = Duration::from_secs(2);

fn run(program: &str, args: &[&str]) -> Option<(bool, String)> {
    output(Command::new(program).args(args), TIMEOUT)
}

/// Runs a program with a hard timeout. Whether it succeeded, and what it printed; None when it is missing,
/// fails to start, or hangs. `lsof` calls it a failure when nothing matches.
fn output(command: &mut Command, timeout: Duration) -> Option<(bool, String)> {
    let mut child = without_window(command).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().ok()?;
    let mut stdout = child.stdout.take()?;
    // Drain on a thread so a large listing can't fill the pipe while we wait on the timer.
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout.read_to_end(&mut buf);
        let _ = tx.send(buf);
    });
    let printed = rx.recv_timeout(timeout).ok();
    if printed.is_none() {
        let _ = child.kill();
    }
    let status = child.wait();
    Some((status.is_ok_and(|s| s.success()), String::from_utf8_lossy(&printed?).into_owned()))
}

#[cfg(unix)]
fn join<'a>(ids: impl Iterator<Item = &'a u32>) -> String {
    ids.map(u32::to_string).collect::<Vec<_>>().join(",")
}

/// Programs whose work, and so whose ports, belong to processes we can't see or link to them.
#[cfg_attr(not(unix), allow(dead_code))]
const WORKS_ELSEWHERE: &[&str] = &["docker", "com.docker.cli", "docker-compose", "podman", "podman-compose", "nerdctl", "localstack", "mvnd", "sudo", "doas"];

#[cfg_attr(not(unix), allow(dead_code))]
fn works_elsewhere(args: &[&str]) -> bool {
    // The program itself, or the script an interpreter runs.
    let mut names = args.iter().take(2).map(|a| a.rsplit('/').next().unwrap_or(a));
    // Gradle hands the job to a daemon, which is often one from an earlier run.
    names.clone().any(|n| WORKS_ELSEWHERE.contains(&n)) || names.next() == Some("java") && args.iter().any(|a| a.contains("gradle"))
}

/// From what `ps` prints for `PS`: the service each process belongs to, by pid, and the services with a
/// program that works elsewhere.
#[cfg_attr(not(unix), allow(dead_code))]
fn parse_ps(output: &str, services: &[u32]) -> (HashMap<u32, u32>, BTreeSet<u32>) {
    let procs: HashMap<u32, (u32, u32, Vec<&str>)> = output
        .lines()
        .filter_map(|line| {
            let mut words = line.split_whitespace();
            let mut number = || words.next()?.parse().ok();
            let (pid, parent, group) = (number()?, number()?, number()?);
            Some((pid, (parent, group, words.collect())))
        })
        .collect();
    let service_of = |mut pid: u32| {
        // No chain of parents is this long; the limit only ends one that goes round in circles.
        for _ in 0..64 {
            let (parent, group, _) = procs.get(&pid)?;
            // One that Auxin didn't start itself may not lead its group.
            if let Some(service) = [group, &pid].into_iter().find(|p| services.contains(p)) {
                return Some(*service);
            }
            pid = *parent;
        }
        None
    };
    let members: HashMap<u32, u32> = procs.keys().filter_map(|pid| Some((*pid, service_of(*pid)?))).collect();
    let unseen = members.iter().filter(|(pid, _)| works_elsewhere(&procs[pid].2)).map(|(_, service)| *service).collect();
    (members, unseen)
}

/// The port in a line of `lsof -F n`: `n*:3000` or `n[::1]:3000`.
fn listed_port(line: &str) -> Option<u16> {
    line.strip_prefix('n')?.rsplit(':').next()?.parse().ok()
}

/// Ports by service, from `lsof -F pn` output: `p<pid>`, then a line for each socket.
#[cfg_attr(not(unix), allow(dead_code))]
fn parse_listeners(output: &str, members: &HashMap<u32, u32>) -> HashMap<u32, Vec<u16>> {
    let mut found: HashMap<u32, BTreeSet<u16>> = HashMap::new();
    let mut current = None;
    for line in output.lines() {
        if let Some(pid) = line.strip_prefix('p') {
            current = pid.parse().ok().and_then(|pid: u32| members.get(&pid));
        } else if let (Some(service), Some(port)) = (current, listed_port(line)) {
            found.entry(*service).or_default().insert(port);
        }
    }
    found.into_iter().map(|(service, ports)| (service, ports.into_iter().collect())).collect()
}

/// The ports listened on, from what Windows' `netstat` prints: `TCP 127.0.0.1:8080 0.0.0.0:0 LISTENING`, the last
/// word in the system's language.
fn parse_netstat(output: &str) -> Vec<u16> {
    let listener = |line: &str| {
        let mut words = line.split_whitespace().skip(1);
        let port = words.next()?.rsplit(':').next()?.parse().ok()?;
        ["0.0.0.0:0", "[::]:0"].contains(&words.next()?).then_some(port)
    };
    output.lines().filter_map(listener).collect()
}

/// The ports listened on, from Linux's `/proc/net/tcp`: `0: 0100007F:1F90 00000000:0000 0A ...`, in hex.
fn parse_proc_net(table: &str) -> Vec<u16> {
    let listener = |line: &str| {
        let mut words = line.split_whitespace().skip(1);
        let port = u16::from_str_radix(words.next()?.rsplit(':').next()?, 16).ok()?;
        (words.nth(1)? == "0A").then_some(port)
    };
    table.lines().filter_map(listener).collect()
}

/// `0.0.0.0:5433->5432/tcp, [::]:5433->5432/tcp, 6379/tcp` → (5433, 5432). Docker writes neighbours as a range.
fn parse_published(ports: &str) -> Vec<(u16, u16)> {
    let range = |s: &str| {
        let (first, last) = s.split_once('-').unwrap_or((s, s));
        Some(first.parse::<u16>().ok()?..=last.parse().ok()?)
    };
    let mut found = BTreeSet::new();
    for port in ports.split(", ") {
        let Some((outside, inside)) = port.strip_suffix("/tcp").and_then(|p| p.split_once("->")) else { continue };
        if let (Some(outside), Some(inside)) = (outside.rsplit(':').next().and_then(range), range(inside)) {
            found.extend(outside.zip(inside));
        }
    }
    found.into_iter().collect()
}

/// Parses `lsof -F pgn` output. A record is `p<pid>`, `g<pgid>`, then per-file fields (`f`, `n`, ...);
/// unknown field letters are ignored.
#[cfg_attr(not(unix), allow(dead_code))]
pub fn parse_lsof(output: &str, groups: &[(String, u32)], port_owner: &HashMap<u16, String>) -> Vec<(String, String)> {
    let mut found = BTreeSet::new();
    // Alias of the process group the current `p` record belongs to.
    let mut current: Option<&str> = None;
    for line in output.lines() {
        let line = line.trim_end();
        let Some(tag) = line.chars().next() else { continue };
        let value = &line[tag.len_utf8()..];
        match tag {
            // A new process starts; its group is unknown until the `g` line.
            'p' => current = None,
            'g' => current = value.parse::<u32>().ok().and_then(|g| groups.iter().find(|(_, id)| *id == g)).map(|(a, _)| a.as_str()),
            'n' => {
                let (Some(from), Some(port)) = (current, remote_port(value)) else { continue };
                if let Some(to) = port_owner.get(&port)
                    && to != from
                {
                    found.insert((from.to_string(), to.clone()));
                }
            }
            _ => {}
        }
    }
    found.into_iter().collect()
}

/// Remote port of `local->remote` (`127.0.0.1:52344->127.0.0.1:8000`, `[::1]:1->[::1]:2`, `localhost:1->localhost:2`).
fn remote_port(name: &str) -> Option<u16> {
    let (_, remote) = name.split_once("->")?;
    let remote = remote.split_whitespace().next()?;
    remote.rsplit_once(':')?.1.parse().ok()
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    fn groups() -> Vec<(String, u32)> {
        vec![("web".into(), 100), ("api".into(), 200)]
    }

    fn owners() -> HashMap<u16, String> {
        HashMap::from([(3000, "web".to_string()), (8000, "api".to_string()), (5000, "db".to_string())])
    }

    fn pair(a: &str, b: &str) -> (String, String) {
        (a.to_string(), b.to_string())
    }

    #[test]
    fn ipv4() {
        let out = "p1234\ng100\nf12\nn127.0.0.1:52344->127.0.0.1:8000\n";
        assert_eq!(parse_lsof(out, &groups(), &owners()), vec![pair("web", "api")]);
    }

    #[test]
    fn ipv6_brackets_and_hostnames() {
        let out = "p1\ng100\nn[::1]:50000->[::1]:5000\np2\ng200\nn[::1]:50001->[::1]:3000\np3\ng100\nnlocalhost:50002->localhost:8000\n";
        assert_eq!(parse_lsof(out, &groups(), &owners()), vec![pair("api", "web"), pair("web", "api"), pair("web", "db")]);
    }

    #[test]
    fn multiple_pids_in_one_group() {
        let out = "p11\ng100\nn127.0.0.1:1->127.0.0.1:8000\np12\ng100\nn127.0.0.1:2->127.0.0.1:5000\nf9\nn127.0.0.1:3->127.0.0.1:8000\n";
        assert_eq!(parse_lsof(out, &groups(), &owners()), vec![pair("web", "api"), pair("web", "db")]);
    }

    #[test]
    fn own_port_ignored() {
        // web talking to its own port, and api's accepted side (remote is an ephemeral port).
        let out = "p1\ng100\nn127.0.0.1:50000->127.0.0.1:3000\np2\ng200\nn127.0.0.1:8000->127.0.0.1:50000\n";
        assert!(parse_lsof(out, &groups(), &owners()).is_empty());
    }

    #[test]
    fn unknown_port_and_unknown_group_ignored() {
        let out = "p1\ng100\nn127.0.0.1:50000->127.0.0.1:9999\np2\ng999\nn127.0.0.1:50001->127.0.0.1:8000\n";
        assert!(parse_lsof(out, &groups(), &owners()).is_empty());
    }

    #[test]
    fn dedupe_and_sort() {
        let out = "p1\ng200\nn[::1]:1->[::1]:5000\np2\ng100\nn127.0.0.1:2->127.0.0.1:8000\nn127.0.0.1:3->127.0.0.1:8000\np3\ng200\nn[::1]:4->[::1]:5000\n";
        assert_eq!(parse_lsof(out, &groups(), &owners()), vec![pair("api", "db"), pair("web", "api")]);
    }

    #[test]
    fn garbage_lines_tolerated() {
        let out = "\nlsof: WARNING: something\nxyz\np\ng\ngabc\nn\nn->\np1\ng100\nnno-arrow\nn127.0.0.1:1->\nn127.0.0.1:1->host:notaport\nTST=ESTABLISHED\nn127.0.0.1:2->127.0.0.1:8000 (ESTABLISHED)\n\u{e9}\n";
        assert_eq!(parse_lsof(out, &groups(), &owners()), vec![pair("web", "api")]);
    }

    #[test]
    fn empty_input() {
        assert!(parse_lsof("", &groups(), &owners()).is_empty());
        assert!(sample_connections(&[], &owners()).is_empty());
    }

    /// As `ps` prints them: pid, parent, group, command line.
    const LISTED: &str = "\
        1     0     1 /sbin/launchd\n\
        50    1    50 /Applications/Auxin.app/Contents/MacOS/auxin\n\
        100   50   100 /bin/zsh -c npm run dev\n\
        101   100  100 npm run dev\n\
        102   101  102 node server.js\n\
        200   50   200 docker compose up\n\
        300   50   300 /bin/zsh -c make up\n\
        301   300  300 python3 /usr/local/bin/podman-compose up\n\
        400   50   400 /usr/bin/java -classpath /w/gradle/wrapper/gradle-wrapper.jar org.gradle.wrapper.GradleWrapperMain bootRun\n\
        500   50   500 /usr/bin/java -jar /w/docker/target/orders.jar\n\
        501   1    500 node left-behind.js\n\
        700   701  700 loop\n\
        701   700  701 loop\n\
        not a process\n";

    #[test]
    fn a_process_belongs_to_the_service_it_was_started_by() {
        let members = |services: &[u32]| {
            let mut members: Vec<_> = parse_ps(LISTED, services).0.into_iter().collect();
            members.sort();
            members
        };
        // 102 has a group of its own, and 501 has lost its parent.
        assert_eq!(members(&[100, 500]), [(100, 100), (101, 100), (102, 100), (500, 500), (501, 500)]);
        // One started in a terminal may be part of a larger group.
        assert_eq!(members(&[101]), [(101, 101), (102, 101)]);
    }

    #[test]
    fn programs_that_work_elsewhere_are_recognised() {
        let (_, unseen) = parse_ps(LISTED, &[100, 200, 300, 400, 500]);
        assert_eq!(unseen.into_iter().collect::<Vec<_>>(), [200, 300, 400]);
    }

    #[test]
    fn listeners_by_service() {
        let members = HashMap::from([(11, 100), (12, 100), (21, 200)]);
        let out = "p11\nf12\nn*:3000\nf13\nn[::1]:9229\np12\nf4\nn127.0.0.1:3000\np21\nf5\nn127.0.0.1:80\np99\nf1\nn*:4000\np\nn*:1\np11\nn*:*\n";
        assert_eq!(parse_listeners(out, &members), HashMap::from([(100, vec![3000, 9229]), (200, vec![80])]));
    }

    #[test]
    fn published_ports_of_a_container() {
        let cases: [(&str, &[(u16, u16)]); 5] = [
            ("0.0.0.0:5433->5432/tcp, [::]:5433->5432/tcp", &[(5433, 5432)]),
            ("6379/tcp", &[]),
            ("", &[]),
            ("0.0.0.0:8080->80/tcp, 0.0.0.0:53->53/udp, 443/tcp", &[(8080, 80)]),
            ("0.0.0.0:3000-3002->4000-4002/tcp, :::9092->9092/tcp", &[(3000, 4000), (3001, 4001), (3002, 4002), (9092, 9092)]),
        ];
        for (text, ports) in cases {
            assert_eq!(parse_published(text), ports, "{text}");
        }
    }

    #[test]
    fn state_of_a_container() {
        use State::*;
        let cases = [
            ("Up Less than a second", Down),
            ("Up 1 second (health: starting)", Down),
            ("Up 2 seconds", Up),
            ("Up 10 seconds (health: starting)", Up),
            ("Up About a minute (healthy)", Up),
            ("Up 3 minutes (Paused)", Down),
            ("Restarting (1) Less than a second ago", Down),
            ("Exited (0) 1 second ago", Done),
            ("Exited (137) 2 days ago", Down),
            ("Created", Down),
            ("", Down),
        ];
        for (status, state) in cases {
            assert_eq!(state_from(status), state, "{status}");
        }
        assert_eq!(
            serde_json::to_value(Container { state: Up, ports: None, project: None }).unwrap(),
            serde_json::json!({ "state": "up", "ports": null, "project": null })
        );
    }

    #[test]
    fn a_program_that_is_missing_fails_or_hangs() {
        assert_eq!(run("auxin-no-such-program", &[]), None);
        #[cfg(unix)]
        {
            assert_eq!(run("sh", &["-c", "echo hi; exit 1"]), Some((false, "hi\n".into())));
            let began = std::time::Instant::now();
            assert_eq!(output(Command::new("sleep").arg("10"), Duration::from_millis(100)), None);
            assert!(began.elapsed() < Duration::from_secs(5));
        }
    }

    /// Smoke test against the real lsof: must not panic, whatever it returns.
    #[test]
    #[ignore]
    fn sample_current_process_group() {
        #[cfg(unix)]
        {
            let pgid = unsafe { libc::getpgid(0) } as u32;
            let got = sample_connections(&[("me".to_string(), pgid)], &owners());
            println!("{got:?}");
        }
    }

    #[cfg(unix)]
    fn strings(words: &[&str]) -> Vec<String> {
        words.iter().map(|w| w.to_string()).collect()
    }

    /// Makes a script that can be run at once. Another program writes it: Linux runs no file that is open for writing, and
    /// what another test is just starting has a copy of all that is open here.
    #[cfg(unix)]
    pub(crate) fn make_program(file: &Path, script: &str) {
        let write = r#"printf '#!/bin/sh\n%s\n' "$2" > "$1" && chmod +x "$1""#;
        assert!(Command::new("sh").args(["-c", write, "sh"]).arg(file).arg(script).status().unwrap().success());
    }

    /// Puts a stand-in for Docker in a folder, and gives the variables to find it with.
    #[cfg(unix)]
    fn stand_in(root: &Path, script: &str) -> [(String, String); 2] {
        let row = r#"row() { printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$@"; }"#;
        make_program(&root.join("docker"), &format!("{row}\n{script}"));
        [("PATH".to_string(), format!("{}:/usr/bin:/bin", root.display())), ("TAG".to_string(), "dev".to_string())]
    }

    #[cfg(unix)]
    #[test]
    fn a_compose_command_is_asked_about_its_containers() {
        let root = tempfile::tempdir().unwrap();
        let docker = |script: &str| stand_in(root.path(), script);
        let env = docker("");
        let ask = |command: &[&str], services: &[&str]| compose_containers(root.path(), &strings(command), &strings(services), &env);

        docker(
            r#"[ -f docker ] && [ "$TAG" = dev ] || exit 1 # in the folder, with the variables
            case "$*" in "compose -f My Infra/c.yml ps -a --orphans=false --format "*" web db") ;; *) exit 1;; esac
            row db False 'Up 5 seconds' shop_default '0.0.0.0:5433->5432/tcp' shop
            row web False 'Up Less than a second' shop_default '0.0.0.0:8080->80/tcp' shop
            row web False 'Up 3 minutes' shop_default '0.0.0.0:8081->80/tcp' shop
            row worker False 'Restarting (1) 3 seconds ago' shop_default '' shop
            row proxy False 'Up 2 hours' host '' shop
            row migrate False 'Exited (0) 2 hours ago' host '' shop
            row shell True 'Up 5 seconds' shop_default '' shop"#,
        );
        let service = |name: &str, state, ports| (name.to_string(), Container { state, ports, project: Some("shop".into()) });
        let found = HashMap::from([
            service("db", State::Up, Some(vec![(5433, 5432)])),
            service("web", State::Up, Some(vec![(8080, 80), (8081, 80)])), // two of them
            service("worker", State::Down, Some(vec![])),
            service("proxy", State::Up, None), // on this machine's own network
            service("migrate", State::Done, Some(vec![])),
        ]);
        assert_eq!(ask(&["docker", "compose", "-f", "My Infra/c.yml"], &["web", "db"]), Some(found));

        docker("exit 0");
        assert_eq!(ask(&["docker", "compose"], &[]), Some(HashMap::new()), "it has no containers");
        docker("exit 1"); // no such file, or the daemon isn't running
        assert_eq!(ask(&["docker", "compose"], &[]), None);
        assert_eq!(ask(&["auxin-no-such-program"], &[]), None);
        assert_eq!(ask(&[], &[]), None);
    }

    /// What docker.exe 29.10 and its Compose print on Windows: the same as elsewhere.
    #[test]
    fn docker_on_windows_is_understood_as_well() {
        const COMPOSE: &str = "\
            db\tFalse\tUp 3 minutes (healthy)\tshop_default\t0.0.0.0:5433->5432/tcp, [::]:5433->5432/tcp\tshop\n\
            db\tTrue\tUp 1 minute\tshop_default\t\tshop\n\
            metrics\tFalse\tUp 2 minutes\thost\t\tshop\n\
            migrate\tFalse\tExited (0) 2 minutes ago\tshop_default\t\tshop\n\
            web\tFalse\tUp 2 minutes\tshop_default\t0.0.0.0:8080-8081->8080-8081/tcp, [::]:8080-8081->8080-8081/tcp, 9000/tcp\tshop\n";
        let root = tempfile::tempdir().unwrap();
        std::fs::write(root.path().join("rows"), COMPOSE).unwrap();
        #[cfg(unix)]
        let (docker, env) = ("docker", stand_in(root.path(), "cat rows"));
        #[cfg(windows)]
        let (docker, env) = ("docker.cmd", [("PATH".to_string(), format!("{};{}", root.path().display(), std::env::var("PATH").unwrap()))]);
        #[cfg(windows)]
        std::fs::write(root.path().join(docker), "@type rows\r\n").unwrap();
        let found = compose_containers(root.path(), &[docker.into(), "compose".into()], &[], &env);
        let service = |name: &str, state, ports| (name.to_string(), Container { state, ports, project: Some("shop".into()) });
        let all = [
            service("db", State::Up, Some(vec![(5433, 5432)])),
            service("metrics", State::Up, None),
            service("migrate", State::Done, Some(vec![])),
            service("web", State::Up, Some(vec![(8080, 8080), (8081, 8081)])),
        ];
        assert_eq!(found, Some(HashMap::from(all)));
    }

    #[cfg(unix)]
    #[test]
    fn docker_lists_the_containers_of_every_project() {
        let root = tempfile::tempdir().unwrap();
        let env = stand_in(
            root.path(),
            r#"[ "$TAG" = dev ] || exit 1
            case "$*" in "--context dev ps --format {{.Names}} {{.ID}}"*) ;; *) exit 1;; esac
            row 'shop-db-1 3f2a91c07b1e' False 'Up 5 seconds' shop_default '0.0.0.0:5433->5432/tcp, [::]:5433->5432/tcp' shop
            row 'proxy 77aa91c07b1e' False 'Up 2 hours' host '' ''
            row 'pg 1f0c91c07b1e' False 'Up 1 second' bridge '0.0.0.0:5434->5432/tcp' ''
            row 'shop-web-1 9b1c91c07b1e' False 'Up 5 seconds' '' '80/tcp' shop # without its port, as someone else has that"#,
        );
        let container = |name: &str, state, ports, project: Option<&str>| (name.to_string(), Container { state, ports, project: project.map(Into::into) });
        let all = HashMap::from([
            container("shop-db-1 3f2a91c07b1e", State::Up, Some(vec![(5433, 5432)]), Some("shop")),
            container("proxy 77aa91c07b1e", State::Up, None, None),
            container("pg 1f0c91c07b1e", State::Down, Some(vec![(5434, 5432)]), None),
            container("shop-web-1 9b1c91c07b1e", State::Up, Some(vec![]), Some("shop")),
        ]);
        assert_eq!(running_containers(&strings(&["docker", "--context", "dev"]), &env), Some(all));

        let env = stand_in(root.path(), "exit 1"); // the daemon isn't running
        assert_eq!(running_containers(&strings(&["docker"]), &env), None);
        assert_eq!(running_containers(&[], &env), None);
    }

    #[cfg(unix)]
    #[test]
    fn docker_knows_the_project_of_a_container_and_the_ports_it_should_have() {
        let root = tempfile::tempdir().unwrap();
        let ask = |script: &str| {
            let env = stand_in(root.path(), script);
            inspect_container(&strings(&["docker", "--context", "dev"]), "shop-db-1", &env)
        };
        let facts = |project: Option<&str>, wants| Some(Facts { project: project.map(Into::into), wants });
        // As Docker 29 has it for one that runs without its port, as someone else has that.
        let db = ask(r#"[ "$TAG" = dev ] || exit 1
            [ "$*" = "--context dev container inspect -- shop-db-1" ] || exit 1
            cat <<'JSON'
            [{"Id": "0a6f", "Name": "/shop-db-1", "Config": {"Labels": {"com.docker.compose.project": "shop"}},
              "HostConfig": {"PortBindings": {
                "5432/tcp": [{"HostIp": "", "HostPort": "5433"}, {"HostIp": "::1", "HostPort": "5434"}],
                "53/udp": [{"HostIp": "", "HostPort": "53"}], "80/tcp": [{"HostIp": "", "HostPort": "8080-8081"}],
                "81/tcp": [{"HostIp": "", "HostPort": ""}], "82/tcp": null, "83/tcp": [{}]}},
              "NetworkSettings": {"Ports": {"5432/tcp": []}}}]
JSON"#);
        // Any port of a range will do, so none of those is missed.
        assert_eq!(db, facts(Some("shop"), vec![5433, 5434]));

        assert_eq!(ask(r#"echo '[{"Config": {"Labels": null}, "HostConfig": {"PortBindings": null}}]'"#), facts(None, vec![]));
        assert_eq!(ask("echo '[{}]'"), facts(None, vec![]));
        assert_eq!(ask("echo '[]'; exit 1"), None, "there is no such container, or the daemon isn't running");
        assert_eq!(ask("echo 'unknown command'"), None);
        assert_eq!(inspect_container(&[], "pg", &[]), None);
        assert_eq!(inspect_container(&strings(&["auxin-no-such-program"]), "pg", &[]), None);
    }

    /// Against the real Docker, which has to run and to have the image alpine. By hand:
    /// `cargo test --lib -- --ignored real_containers`
    #[cfg(unix)]
    #[test]
    #[ignore]
    fn real_containers_are_told_apart_by_file() {
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir(root.path().join("My Infra")).unwrap();
        std::os::unix::fs::symlink("My Infra", root.path().join("link")).unwrap();
        let compose = |file: &str, args: &[&str]| {
            let mut c = Command::new("docker");
            c.args(["compose", "-p", "auxin-lf-real", "-f", file]).args(args).current_dir(root.path());
            c.stdout(Stdio::null()).stderr(Stdio::null()).status().unwrap().success()
        };
        let ask = |file: &str, services: &[&str]| {
            compose_containers(root.path(), &strings(&["docker", "compose", "-p", "auxin-lf-real", "-f", file]), &strings(services), &[]).map(|found| {
                let mut found: Vec<_> = found.into_iter().map(|(name, c)| (name, c.state)).collect();
                found.sort();
                found
            })
        };
        let (db, app) = ("My Infra/db.yml", "My Infra/app.yml");
        let service = |name: &str, more: &str| format!("  {name}:\n    image: alpine\n    init: true\n    {more}\n");
        std::fs::write(root.path().join(db), format!("services:\n{}", service("db", "command: sleep 60\n    ports: ['127.0.0.1::5432']"))).unwrap();
        let services = service("web", "command: sleep 60") + &service("job", "command: 'true'") + &service("tool", "profiles: [dev]\n    command: sleep 60");
        std::fs::write(root.path().join(app), format!("services:\n{services}")).unwrap();

        let up = |name: &str| (name.to_string(), State::Up);
        let mut seen = vec![ask(app, &[])];
        for (file, args) in [(db, &["up", "-d"][..]), (app, &["up", "-d", "web", "job", "tool"]), (app, &["run", "-d", "web", "sleep", "60"])] {
            assert!(compose(file, args));
            std::thread::sleep(Duration::from_millis(2_500));
            seen.push(ask(app, &[]));
        }
        seen.extend([ask(app, &["tool"]), ask(db, &[]), ask("link/db.yml", &[]), ask("nope.yml", &[])]);
        let running = running_containers(&strings(&["docker"]), &[]).unwrap();
        // The app reads this off the log of a command that Compose can't be asked about: `composedContainer`.
        let again = Command::new("docker").args(["compose", "-p", "auxin-lf-real", "-f", db, "up", "-d"]).current_dir(root.path()).output().unwrap();
        compose(app, &["--profile", "dev", "down", "--remove-orphans", "-t", "1"]);
        let (_, db_container) = running.iter().find(|(name, _)| name.starts_with("auxin-lf-real-db-1 ")).unwrap();
        assert!(db_container.state == State::Up && db_container.ports.as_ref().is_some_and(|p| p[0].1 == 5432));
        let words = |out: &std::process::Output| String::from_utf8_lossy(&out.stderr).split_whitespace().collect::<Vec<_>>().join(" ");
        let said = words(&again);
        assert!(said.contains("Container auxin-lf-real-db-1 Running"), "{said}");
        let (none, both) = (Some(vec![]), Some(vec![("job".to_string(), State::Done), up("web")]));
        assert_eq!(seen, [none.clone(), none, both.clone(), both, Some(vec![up("tool")]), Some(vec![up("db")]), Some(vec![up("db")]), None]);

        // Two projects want the same port. Docker refuses it to the second once, and then starts its container without.
        let port = real::free_port();
        std::fs::write(root.path().join("one.yml"), format!("services:\n{}", service("db", &format!("command: sleep 60\n    ports: ['{port}:5432']"))))
            .unwrap();
        let project = |name: &str, args: &[&str]| {
            Command::new("docker").args(["compose", "-p", name, "-f", "one.yml"]).args(args).current_dir(root.path()).output().unwrap()
        };
        let ups = ["auxin-lf-first", "auxin-lf-second", "auxin-lf-second"].map(|name| project(name, &["up", "-d"]));
        let docker = strings(&["docker"]);
        let known = ["auxin-lf-first-db-1", "auxin-lf-second-db-1", "auxin-lf-none"].map(|name| inspect_container(&docker, name, &[]));
        let mut has: Vec<_> = running_containers(&docker, &[]).unwrap().into_iter().collect();
        for name in ["auxin-lf-first", "auxin-lf-second"] {
            project(name, &["down", "-t", "1"]);
        }
        assert_eq!(ups.each_ref().map(|up| up.status.success()), [true, false, true]);
        assert!(words(&ups[1]).contains("on endpoint auxin-lf-second-db-1 ("), "{}", words(&ups[1]));
        has.retain(|(name, _)| name.starts_with("auxin-lf-first-") || name.starts_with("auxin-lf-second-"));
        has.sort_by(|a, b| a.0.cmp(&b.0));
        let project = |name: &str| Some(name.to_string());
        let listed: Vec<_> = has.into_iter().map(|(_, c)| (c.project, c.ports.unwrap())).collect();
        assert_eq!(listed, [(project("auxin-lf-first"), vec![(port, 5432)]), (project("auxin-lf-second"), vec![])]);
        let facts = |name: &str| Some(Facts { project: project(name), wants: vec![port] });
        assert_eq!(known, [facts("auxin-lf-first"), facts("auxin-lf-second"), None]);
    }

    #[test]
    fn every_open_port_as_each_system_lists_them() {
        let windows = "\r\n\
            Aktive Verbindungen\r\n\r\n  Proto  Lokale Adresse         Remoteadresse          Status\r\n\
            \x20 TCP    0.0.0.0:135            0.0.0.0:0              ABH\u{d6}REN\r\n\
            \x20 TCP    127.0.0.1:50000        127.0.0.1:135          HERGESTELLT\r\n\
            \x20 TCP    [::1]:8080             [::]:0                 ABH\u{d6}REN\r\n\
            \x20 UDP    0.0.0.0:5353           *:*                                    \r\n";
        assert_eq!(parse_netstat(windows), [135, 8080]);
        let linux = "\
            \x20 sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n\
            \x20  0: 0100007F:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 31337 1\n\
            \x20  1: 0100007F:D2F0 0100007F:1F90 01 00000000:00000000 00:00000000 00000000  1000        0 31338 1\n\
            \x20  0: 00000000000000000000000000000000:1538 00000000000000000000000000000000:0000 0A 00000000:00000000\n";
        assert_eq!(parse_proc_net(linux), [8080, 5432]);
    }

    /// Whether a port closes once its listener is gone. That can take a moment: a program that another test is just
    /// starting has a copy of all that is open here, and another test may have the same port at another address.
    pub(crate) fn closes(is_open: impl Fn() -> bool) -> bool {
        for _ in 0..500 {
            if !is_open() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        false
    }

    #[test]
    fn an_open_port_is_listed_for_as_long_as_it_is_open() {
        for host in ["127.0.0.1:0", "[::1]:0"] {
            // A machine may be without IPv6.
            let Ok(listener) = std::net::TcpListener::bind(host) else { continue };
            let port = listener.local_addr().unwrap().port();
            assert!(open_ports().contains(&port), "{host}");
            drop(listener);
            assert!(closes(|| open_ports().contains(&port)), "{host}");
        }
    }

    /// Real processes: which one has a port has to come from the system.
    #[cfg(unix)]
    pub(crate) mod real {
        use super::*;
        use std::os::unix::process::CommandExt;
        use std::process::{Child, Command, Stdio};
        use std::time::Instant;

        /// Not a test by itself, but the server that the tests below run, by starting this very program again.
        /// It waits, takes the first free port from AUXIN_TEST_PORT on, or only that one, and keeps running either way.
        #[test]
        fn server() {
            let Ok(port) = std::env::var("AUXIN_TEST_PORT") else { return };
            let number = |name: &str| std::env::var(name).ok().and_then(|v| v.parse::<u16>().ok()).unwrap_or(0);
            if number("AUXIN_TEST_CHILD") == 1 {
                // As air and cargo-watch do: the server gets a group of its own.
                let mut child = serve(port.parse().unwrap(), &[("AUXIN_TEST_CHILD", "0")]).process_group(0).spawn().unwrap();
                let _ = child.wait();
                return;
            }
            std::thread::sleep(Duration::from_millis(number("AUXIN_TEST_WAIT_MS").into()));
            let first: u16 = port.parse().unwrap();
            let _listener = (first..=first + number("AUXIN_TEST_MOVES")).find_map(|p| std::net::TcpListener::bind(("127.0.0.1", p)).ok());
            // Gone by itself should the test not get to stop it.
            std::thread::sleep(Duration::from_secs(20));
        }

        pub(crate) fn serve(port: u16, env: &[(&str, &str)]) -> Command {
            let mut c = Command::new(std::env::current_exe().unwrap());
            c.args(["conns::tests::real::server", "--exact"]).env("AUXIN_TEST_PORT", port.to_string()).envs(env.iter().copied());
            c.stdout(Stdio::null()).stderr(Stdio::null());
            c
        }

        /// A process group, as the services have, that ends with the test.
        pub(crate) struct Service(Child);

        impl Service {
            pub(crate) fn start(command: &mut Command) -> Self {
                Self(command.process_group(0).spawn().unwrap())
            }
            pub(crate) fn group(&self) -> u32 {
                self.0.id()
            }
        }

        impl Drop for Service {
            fn drop(&mut self) {
                // Its own children first: one of them may have a group of its own.
                if let Some((_, ps)) = run("ps", PS) {
                    for pid in parse_ps(&ps, &[self.group()]).0.keys() {
                        unsafe { libc::kill(*pid as i32, libc::SIGKILL) };
                    }
                }
                let _ = self.0.wait();
            }
        }

        pub(crate) fn free_port() -> u16 {
            std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port()
        }

        /// One below those the system gives out. macOS does that in order, so a server that moves on from such a port
        /// would take the one another test has just been given.
        fn free_port_with_free_ones_after_it() -> u16 {
            let first = 20_000 + (std::process::id() % 10_000) as u16;
            (first..).find(|port| std::net::TcpListener::bind(("127.0.0.1", *port)).is_ok()).unwrap()
        }

        /// What the service listens on, as soon as that's something.
        pub(crate) fn soon(service: &Service) -> Vec<u16> {
            let until = Instant::now() + Duration::from_secs(10);
            while Instant::now() < until {
                if let Some(ports) = ports(service).filter(|p| !p.is_empty()) {
                    return ports;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            panic!("it listens on nothing");
        }

        fn ports(service: &Service) -> Option<Vec<u16>> {
            listening_ports(&[service.group()])[&service.group()].clone()
        }

        #[test]
        fn two_servers_that_want_the_same_port() {
            let port = free_port_with_free_ones_after_it();
            let first = Service::start(&mut serve(port, &[]));
            assert_eq!(soon(&first), [port]);
            let stuck = Service::start(&mut serve(port, &[]));
            let moves = Service::start(&mut serve(port, &[("AUXIN_TEST_MOVES", "50")]));
            let moved = soon(&moves);
            assert!(moved.len() == 1 && moved[0] > port, "{moved:?}");

            // One look for all of them.
            let look = listening_ports(&[first.group(), stuck.group(), moves.group()]);
            assert_eq!(look[&first.group()], Some(vec![port]));
            assert_eq!(look[&stuck.group()], Some(vec![]), "the port is open, but not its own");
            assert_eq!(look[&moves.group()], Some(moved));
        }

        /// As npm does: a shell that waits for the server it started.
        fn through_a_shell(port: u16) -> Command {
            let mut shell = Command::new("sh");
            let server = serve(port, &[]);
            shell.args(["-c", "\"$@\" & wait", "sh"]).arg(server.get_program()).args(server.get_args());
            shell.env("AUXIN_TEST_PORT", port.to_string()).stdout(Stdio::null()).stderr(Stdio::null());
            shell
        }

        #[test]
        fn a_child_that_does_the_listening() {
            let port = free_port();
            assert_eq!(soon(&Service::start(&mut through_a_shell(port))), [port]);

            let port = free_port();
            assert_eq!(soon(&Service::start(&mut serve(port, &[("AUXIN_TEST_CHILD", "1")]))), [port], "in a group of its own");
        }

        #[test]
        fn a_service_started_in_a_terminal() {
            // `auxin run` leaves it in the terminal's group. What else is in there, like this test, isn't the service.
            let _other = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let port = free_port();
            assert_eq!(soon(&Service(through_a_shell(port).spawn().unwrap())), [port]);
        }

        #[test]
        fn a_server_that_listens_late() {
            let port = free_port();
            let service = Service::start(&mut serve(port, &[("AUXIN_TEST_WAIT_MS", "1500")]));
            assert_eq!(ports(&service), Some(vec![]));
            assert_eq!(soon(&service), [port]);
        }

        #[test]
        fn a_command_that_works_elsewhere_cant_be_judged() {
            let bin = tempfile::tempdir().unwrap();
            let docker = bin.path().join("docker");
            std::fs::write(&docker, "sleep 20 & wait").unwrap();
            let service = Service::start(Command::new("sh").arg(&docker).arg("up"));
            assert_eq!(ports(&service), None);
        }

        #[test]
        fn a_group_that_is_gone_listens_on_nothing() {
            let service = Service::start(&mut Command::new("true"));
            let group = service.group();
            drop(service);
            assert_eq!(listening_ports(&[group]), HashMap::from([(group, Some(vec![]))]));
        }
    }
}
