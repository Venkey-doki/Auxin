//! Services get addresses of Auxin's for their traces. Many programs send even what is for this machine through
//! HTTP_PROXY, Python's `requests` among them, unless NO_PROXY names it. The proxy would get the traces, and the
//! Langfuse keys sent with them, unencrypted, and Auxin would get nothing. `cli/` includes this file as well.

/// Auxin's addresses are plain http, so HTTPS_PROXY is never used for them.
const PROXIES: [&str; 4] = ["HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"];
/// Without the port, which `requests` doesn't expect there.
const HERE: &str = "127.0.0.1";

/// The variables that let a program reach Auxin directly, if `given` has an address of Auxin's and `own`, which looks up
/// what the program has set already, a proxy. Without a proxy they would do harm: Python then ignores the system's.
pub fn direct<'a>(given: impl IntoIterator<Item = (&'a str, &'a str)>, own: impl Fn(&str) -> Option<String>) -> Vec<(&'static str, String)> {
    let traces_come_here = |(name, value): (&str, &str)| (name.starts_with("OTEL_") || name.starts_with("LANGFUSE_")) && value.starts_with("http://127.0.0.1:");
    let own = |name: &str| own(name).filter(|value| !value.is_empty());
    if !given.into_iter().any(traces_come_here) || !PROXIES.iter().any(|name| own(name).is_some()) {
        return vec![];
    }
    let with_here = |(name, other)| {
        // Programs that read both names go by one, so neither may lack what is only in the other.
        let hosts = own(name).or_else(|| own(other)).unwrap_or_default();
        let has_it = hosts.split(',').any(|host| ["*", HERE].contains(&host.trim()));
        (name, if has_it { hosts } else { format!("{hosts},{HERE}").trim_start_matches(',').into() })
    };
    [("NO_PROXY", "no_proxy"), ("no_proxy", "NO_PROXY")].map(with_here).into()
}

#[cfg(test)]
mod tests {
    use super::*;

    const TRACES: (&str, &str) = ("OTEL_EXPORTER_OTLP_ENDPOINT", "http://127.0.0.1:4318");
    const PROXY: (&str, &str) = ("HTTP_PROXY", "http://proxy.corp:3128");

    /// What NO_PROXY and no_proxy become for a program that has `own` set.
    fn with(given: (&str, &str), own: &[(&str, &str)]) -> Vec<String> {
        let set = direct([("OTEL_SERVICE_NAME", "api"), given], |name| own.iter().find(|(k, _)| *k == name).map(|(_, v)| v.to_string()));
        assert!(set.is_empty() || (set[0].0, set[1].0) == ("NO_PROXY", "no_proxy"));
        set.into_iter().map(|(_, value)| value).collect()
    }

    #[test]
    fn a_proxy_is_not_used_for_auxins_own_addresses() {
        for name in ["HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"] {
            assert_eq!(with(TRACES, &[(name, "http://proxy.corp:3128")]), ["127.0.0.1"; 2], "{name}");
        }
        assert_eq!(with(("LANGFUSE_BASE_URL", "http://127.0.0.1:50123/langfuse"), &[PROXY]), ["127.0.0.1"; 2]);
    }

    #[test]
    fn hosts_that_the_program_reaches_directly_stay() {
        // Python reads the lower-case one first, so it has to have what was in the other.
        assert_eq!(with(TRACES, &[PROXY, ("NO_PROXY", "db.corp, .local")]), ["db.corp, .local,127.0.0.1"; 2]);
        assert_eq!(with(TRACES, &[PROXY, ("NO_PROXY", "a"), ("no_proxy", "b")]), ["a,127.0.0.1", "b,127.0.0.1"]);
        for enough in ["*", "localhost, 127.0.0.1", "127.0.0.1,a"] {
            assert_eq!(with(TRACES, &[PROXY, ("no_proxy", enough)]), [enough; 2]);
        }
        // Python doesn't split at spaces.
        assert_eq!(with(TRACES, &[PROXY, ("NO_PROXY", "a 127.0.0.1")]), ["a 127.0.0.1,127.0.0.1"; 2]);
    }

    #[test]
    fn nothing_is_set_without_need() {
        assert!(with(TRACES, &[]).is_empty());
        assert!(with(TRACES, &[("HTTP_PROXY", ""), ("NO_PROXY", "a"), ("HTTPS_PROXY", "http://proxy.corp:3128")]).is_empty());
        assert!(with(("OTEL_EXPORTER_OTLP_ENDPOINT", "https://traces.corp"), &[PROXY]).is_empty());
        // An address that isn't about traces is the service's own business.
        assert!(with(("API_URL", "http://127.0.0.1:8000"), &[PROXY]).is_empty());
    }
}
