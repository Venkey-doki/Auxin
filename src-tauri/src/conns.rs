//! What the services' processes have open, asked of the system: which ports they listen on, and
//! (sampled with `lsof` during a flow) which TCP connections they hold to each other.

use std::collections::{BTreeSet, HashMap};
use std::path::Path;
use std::time::Duration;

/// `groups`: (alias, process-group id). `port_owner`: listening port → alias.
/// Returns (from_alias, to_alias) pairs, deduplicated, sorted.
#[cfg(unix)]
pub fn sample_connections(groups: &[(String, u32)], port_owner: &HashMap<u16, String>) -> Vec<(String, String)> {
    if groups.is_empty() || port_owner.is_empty() {
        return Vec::new();
    }
    let pgids = join(groups.iter().map(|(_, g)| g));
    match run("lsof", &["-nP", "-a", "-iTCP", "-sTCP:ESTABLISHED", "-g", &pgids, "-F", "pgn"], &[], TIMEOUT) {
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
        let (_, ps) = run("ps", PS, &[], TIMEOUT)?;
        let (members, unseen) = parse_ps(&ps, services);
        if members.is_empty() {
            return Some((HashMap::new(), unseen));
        }
        let (_, out) = run("lsof", &["-nP", "-a", "-iTCP", "-sTCP:LISTEN", "-p", &join(members.keys()), "-F", "pn"], &[], TIMEOUT)?;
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

/// Files that Compose looks for by itself.
const COMPOSE_FILES: &[&str] = &["compose.yaml", "compose.yml", "docker-compose.yaml", "docker-compose.yml"];

/// The running containers of the Compose project that a command in `cwd` starts, each as the ports it publishes:
/// (on this machine, inside the container). None when Docker can't say.
// TODO: Windows, once it's checked how Docker writes the folder there.
pub fn compose_containers(cwd: &Path, file: Option<&str>, env: &[(String, String)]) -> Option<Vec<Vec<(u16, u16)>>> {
    // As Compose does: the folder of the file it's given, else the nearest one with a compose file.
    let folder = match file {
        Some(f) => cwd.join(f).parent()?.to_path_buf(),
        None => cwd.ancestors().find(|d| COMPOSE_FILES.iter().any(|f| d.join(f).is_file()))?.to_path_buf(),
    };
    if cfg!(windows) {
        return None;
    }
    let label = format!("label=com.docker.compose.project.working_dir={}", folder.canonicalize().ok()?.display());
    // The first call after Docker has been idle can take seconds.
    let (ok, out) = run("docker", &["ps", "--filter", &label, "--format", "{{.Ports}}"], env, Duration::from_secs(5))?;
    ok.then(|| out.lines().map(parse_published).collect())
}

#[cfg_attr(not(unix), allow(dead_code))]
const TIMEOUT: Duration = Duration::from_secs(2);

/// Runs a program with a hard timeout. Whether it succeeded, and what it printed; None when it is missing,
/// fails to start, or hangs. `lsof` calls it a failure when nothing matches.
fn run(program: &str, args: &[&str], env: &[(String, String)], timeout: Duration) -> Option<(bool, String)> {
    use std::io::Read;
    use std::process::{Command, Stdio};
    use std::sync::mpsc;

    let mut child =
        Command::new(program).args(args).envs(env.iter().cloned()).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().ok()?;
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

/// Ports by service, from `lsof -F pn` output: `p<pid>`, then `n*:3000` or `n[::1]:3000` for each socket.
#[cfg_attr(not(unix), allow(dead_code))]
fn parse_listeners(output: &str, members: &HashMap<u32, u32>) -> HashMap<u32, Vec<u16>> {
    let mut found: HashMap<u32, BTreeSet<u16>> = HashMap::new();
    let mut current = None;
    for line in output.lines() {
        if let Some(pid) = line.strip_prefix('p') {
            current = pid.parse().ok().and_then(|pid: u32| members.get(&pid));
        } else if let (Some(service), Some(name)) = (current, line.strip_prefix('n'))
            && let Some(port) = name.rsplit(':').next().and_then(|p| p.parse().ok())
        {
            found.entry(*service).or_default().insert(port);
        }
    }
    found.into_iter().map(|(service, ports)| (service, ports.into_iter().collect())).collect()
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
mod tests {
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
    fn a_program_that_is_missing_fails_or_hangs() {
        assert_eq!(run("auxin-no-such-program", &[], &[], TIMEOUT), None);
        #[cfg(unix)]
        {
            assert_eq!(run("sh", &["-c", "echo hi; exit 1"], &[], TIMEOUT), Some((false, "hi\n".into())));
            let began = std::time::Instant::now();
            assert_eq!(run("sleep", &["10"], &[], Duration::from_millis(100)), None);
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

    /// With a stand-in for Docker that prints the filter it was given: which folder is asked about?
    #[cfg(unix)]
    #[test]
    fn a_compose_project_is_found_by_its_folder() {
        use std::os::unix::fs::PermissionsExt;
        let base = tempfile::tempdir().unwrap();
        let root = base.path().canonicalize().unwrap();
        for d in ["bin", "shop/db", "infra"] {
            std::fs::create_dir_all(root.join(d)).unwrap();
        }
        std::fs::write(root.join("shop/compose.yml"), "").unwrap();
        let docker = |script: &str| {
            std::fs::write(root.join("bin/docker"), format!("#!/bin/sh\n{script}\n")).unwrap();
            std::fs::set_permissions(root.join("bin/docker"), std::fs::Permissions::from_mode(0o755)).unwrap();
        };
        let env = vec![("PATH".to_string(), format!("{}:/usr/bin:/bin", root.join("bin").display())), ("ROOT".to_string(), root.display().to_string())];
        let ask = |cwd: &str, file: Option<&str>| compose_containers(&root.join(cwd), file, &env);

        docker(r#"case "$3" in "label=com.docker.compose.project.working_dir=$ROOT/shop") echo '0.0.0.0:5433->5432/tcp'; echo '';; esac"#);
        let running = Some(vec![vec![(5433, 5432)], vec![]]);
        assert_eq!(ask("shop", None), running);
        assert_eq!(ask("shop/db", None), running, "the compose file is in the folder above");
        assert_eq!(ask("infra", Some("../shop/compose.dev.yml")), running, "the command names a file elsewhere");
        assert_eq!(ask("shop", Some("../infra/compose.yml")), Some(vec![]), "none of its containers run");
        assert_eq!(ask("infra", None), None, "no compose file to go by");

        docker("exit 1"); // the daemon isn't running
        assert_eq!(ask("shop", None), None);
    }

    /// Real processes: which one has a port has to come from the system.
    #[cfg(unix)]
    mod real {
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

        fn serve(port: u16, env: &[(&str, &str)]) -> Command {
            let mut c = Command::new(std::env::current_exe().unwrap());
            c.args(["conns::tests::real::server", "--exact"]).env("AUXIN_TEST_PORT", port.to_string()).envs(env.iter().copied());
            c.stdout(Stdio::null()).stderr(Stdio::null());
            c
        }

        /// A process group, as the services have, that ends with the test.
        struct Service(Child);

        impl Service {
            fn start(command: &mut Command) -> Self {
                Self(command.process_group(0).spawn().unwrap())
            }
            fn group(&self) -> u32 {
                self.0.id()
            }
        }

        impl Drop for Service {
            fn drop(&mut self) {
                // Its own children first: one of them may have a group of its own.
                if let Some((_, ps)) = run("ps", PS, &[], TIMEOUT) {
                    for pid in parse_ps(&ps, &[self.group()]).0.keys() {
                        unsafe { libc::kill(*pid as i32, libc::SIGKILL) };
                    }
                }
                let _ = self.0.wait();
            }
        }

        fn free_port() -> u16 {
            std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port()
        }

        /// What the service listens on, as soon as that's something.
        fn soon(service: &Service) -> Vec<u16> {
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
            let port = free_port();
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

        #[test]
        fn a_child_that_does_the_listening() {
            let port = free_port();
            // As npm does: a shell that waits for the server it started.
            let mut shell = Command::new("sh");
            let server = serve(port, &[]);
            shell.args(["-c", "\"$@\" & wait", "sh"]).arg(server.get_program()).args(server.get_args());
            shell.env("AUXIN_TEST_PORT", port.to_string()).stdout(Stdio::null()).stderr(Stdio::null());
            assert_eq!(soon(&Service::start(&mut shell)), [port]);

            let port = free_port();
            assert_eq!(soon(&Service::start(&mut serve(port, &[("AUXIN_TEST_CHILD", "1")]))), [port], "in a group of its own");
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
