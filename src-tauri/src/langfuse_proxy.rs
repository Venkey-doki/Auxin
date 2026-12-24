//! Pass-through for services that already use Langfuse. Auxin starts such a service with this as its
//! Langfuse address: every request goes on to its real Langfuse unchanged, and the traces among them
//! are copied into `OtelState`. It is the only part of Auxin that sends a service's data anywhere,
//! so it serves only services switched on by the user and contacts only the address it was given.

use crate::otel::{OtelState, decode};
use http_body_util::BodyExt as _;
use hyper::body::{Bytes, Incoming};
use hyper::http::uri::Authority;
use hyper::{HeaderMap, Method, Request, Response, StatusCode, Version, header, server::conn::http1, service::service_fn};
use hyper_util::rt::TokioIo;
use reqwest::{Body, Client, Url, redirect::Policy};
use std::collections::HashMap;
use std::convert::Infallible;
use std::error::Error;
use std::net::Ipv4Addr;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::net::{TcpListener, TcpSocket};

/// Where the SDKs send traces, after their base URL.
const TRACES: &str = "/api/public/otel/v1/traces";
/// About one connection rather than the message (RFC 9110, 7.6.1), so each side has its own.
const HOP_BY_HOP: [&str; 8] = ["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade"];

/// The pass-throughs running, as local ports by the address they lead to.
#[derive(Default)]
pub struct Proxies(Mutex<HashMap<String, u16>>);

struct Upstream {
    /// Scheme, host and port only.
    address: Url,
    client: Client,
    traces: Arc<OtelState>,
}

impl Proxies {
    /// The local port that leads to the server of `upstream`, until the app exits. A path in `upstream`
    /// isn't added to requests: it belongs in the address the service gets. Must run inside the tokio runtime.
    pub fn port_for(&self, upstream: &str, traces: &Arc<OtelState>) -> Result<u16, String> {
        // Doesn't repeat the address, which can have a password in it.
        let url = Url::parse(upstream).ok().filter(|u| matches!(u.scheme(), "http" | "https"));
        let origin = url.ok_or("The Langfuse address has to start with http:// or https://")?.origin().ascii_serialization();
        let mut ports = self.0.lock().unwrap();
        if let Some(&port) = ports.get(&origin) {
            return Ok(port);
        }
        // Contacts only that address: a redirect is the service's to follow or not, and proxy settings in
        // Auxin's own environment don't count. Answers stay compressed as they came.
        let client = Client::builder().redirect(Policy::none()).no_proxy().no_gzip().no_brotli().build().map_err(|e| e.to_string())?;
        let address = Url::parse(&origin).map_err(|e| e.to_string())?;
        let bound = TcpSocket::new_v4().and_then(|s| {
            s.bind((Ipv4Addr::LOCALHOST, 0).into())?;
            let listener = s.listen(128)?;
            Ok((listener.local_addr()?.port(), listener))
        });
        let (port, listener) = bound.map_err(|e| format!("Couldn't open a local port: {e}"))?;
        tauri::async_runtime::spawn(serve(listener, Arc::new(Upstream { address, client, traces: traces.clone() })));
        ports.insert(origin, port);
        Ok(port)
    }

    pub fn ports(&self) -> Vec<u16> {
        self.0.lock().unwrap().values().copied().collect()
    }
}

async fn serve(listener: TcpListener, upstream: Arc<Upstream>) {
    loop {
        let Ok((stream, _)) = listener.accept().await else {
            // Out of file descriptors and the like; don't spin.
            tokio::time::sleep(Duration::from_millis(100)).await;
            continue;
        };
        let upstream = upstream.clone();
        tauri::async_runtime::spawn(async move {
            let svc = service_fn(move |req| {
                let upstream = upstream.clone();
                async move { Ok::<_, Infallible>(upstream.forward(req).await) }
            });
            let _ = http1::Builder::new().serve_connection(TokioIo::new(stream), svc).await;
        });
    }
}

impl Upstream {
    async fn forward(&self, req: Request<Incoming>) -> Response<Body> {
        // As in the receiver: the SDKs send no Origin, and a web page can't leave it out of a POST. It can of a GET to its
        // own address, and its name may lead here.
        if req.headers().contains_key(header::ORIGIN) || !names_this_machine(req.headers()) {
            return answer(StatusCode::FORBIDDEN, "Web pages can't use this address.".into());
        }
        // Set piece by piece, so that nothing in the request can change the host.
        let mut url = self.address.clone();
        url.set_path(req.uri().path());
        url.set_query(req.uri().query());
        // A link to a trace, which the SDKs build on the address they were given, opened in a browser.
        if req.headers().get("sec-fetch-mode").is_some_and(|v| v == "navigate") {
            return Response::builder().status(StatusCode::TEMPORARY_REDIRECT).header(header::LOCATION, url.as_str()).body(Body::default()).unwrap();
        }

        let (mut parts, body) = req.into_parts();
        let body = if parts.method == Method::POST && parts.uri.path().ends_with(TRACES) {
            // Read in full first, because nothing reads it when Langfuse is down. The SDK holds all of it too.
            let Ok(body) = body.collect().await else {
                return answer(StatusCode::BAD_REQUEST, "The request ended early.".into());
            };
            let body = body.to_bytes();
            self.copy(&parts.headers, body.clone());
            Body::from(body)
        } else {
            Body::wrap(body)
        };
        drop_hop_by_hop(&mut parts.headers);
        parts.headers.remove(header::HOST);
        match self.client.request(parts.method, url).headers(parts.headers).body(body).send().await {
            Ok(res) => {
                let mut res = Response::from(res);
                *res.version_mut() = Version::HTTP_11;
                drop_hop_by_hop(res.headers_mut());
                res
            }
            Err(e) => {
                // The innermost cause says what went wrong; the outer ones can carry the full URL.
                let e = e.without_url();
                let mut cause: &dyn Error = &e;
                while let Some(inner) = cause.source() {
                    cause = inner;
                }
                answer(StatusCode::BAD_GATEWAY, format!("Auxin couldn't reach Langfuse at {}: {cause}", self.address.origin().ascii_serialization()))
            }
        }
    }

    /// Adds a trace request's spans to Auxin's, on another thread: the request doesn't wait for this or depend on it.
    fn copy(&self, headers: &HeaderMap, body: Bytes) {
        let is = |name, value: &str| headers.get(name).is_some_and(|v| v.as_bytes().to_ascii_lowercase().starts_with(value.as_bytes()));
        let (json, gzip) = (is(header::CONTENT_TYPE, "application/json"), is(header::CONTENT_ENCODING, "gzip"));
        let traces = self.traces.clone();
        tauri::async_runtime::spawn_blocking(move || {
            if let Ok(spans) = decode(&body, json, gzip) {
                // SDKs send a batch again when Langfuse fails.
                traces.insert_new(spans);
            }
        });
    }
}

fn names_this_machine(headers: &HeaderMap) -> bool {
    let host = headers.get(header::HOST).and_then(|v| Authority::try_from(v.as_bytes()).ok());
    host.is_some_and(|h| ["127.0.0.1", "localhost"].contains(&h.host()))
}

fn answer(status: StatusCode, text: String) -> Response<Body> {
    Response::builder().status(status).body(Body::from(text)).unwrap()
}

fn drop_hop_by_hop(headers: &mut HeaderMap) {
    let listed = headers.get_all(header::CONNECTION).iter().filter_map(|v| v.to_str().ok()).collect::<Vec<_>>().join(",");
    for name in listed.split(',').map(str::trim).chain(HOP_BY_HOP) {
        headers.remove(name);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{Compression, write::GzEncoder};
    use http_body_util::Full;
    use std::io::{Read as _, Write as _};
    use std::net::{TcpListener, TcpStream};
    use std::sync::mpsc;
    use tauri::async_runtime::block_on;

    const JSON: (&str, &str) = ("content-type", "application/json");
    const PROTOBUF: (&str, &str) = ("content-type", "application/x-protobuf");
    const LOGIN: (&str, &str) = ("authorization", "Basic cGstdGVzdDpzay10ZXN0");
    const TRACE_ID: &str = "5b8efff798038103d269b633813fc60c";
    const EXPORT: &str = r#"{"resourceSpans":[{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"planner"}}]},"scopeSpans":[{"spans":[
        {"traceId":"5b8efff798038103d269b633813fc60c","spanId":"eee19b7ec3c1b174","name":"plan","kind":1,"startTimeUnixNano":"1729958400123456789","endTimeUnixNano":"1729958400173456789"},
        {"traceId":"5b8efff798038103d269b633813fc60c","spanId":"aaaaaaaaaaaaaaaa","parentSpanId":"eee19b7ec3c1b174","name":"ask","kind":3,"startTimeUnixNano":"1729958400130000000","endTimeUnixNano":"1729958400140000000"}]}]}]}"#;

    struct Seen {
        method: Method,
        path: String,
        headers: HeaderMap,
        body: Bytes,
    }

    /// A Langfuse server that records what it is sent and always gives the same answer.
    fn langfuse(status: u16, headers: &'static [(&str, &str)], body: &'static [u8]) -> (String, Arc<Mutex<Vec<Seen>>>) {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let log = seen.clone();
        let answer = move |req: Request<Incoming>| {
            let log = log.clone();
            async move {
                let (parts, sent) = req.into_parts();
                let sent = sent.collect().await.unwrap().to_bytes();
                log.lock().unwrap().push(Seen { method: parts.method, path: parts.uri.to_string(), headers: parts.headers, body: sent });
                let mut res = Response::builder().status(status);
                for (k, v) in headers {
                    res = res.header(*k, *v);
                }
                Ok::<_, Infallible>(res.body(Full::new(Bytes::from_static(body))).unwrap())
            }
        };
        let listener = block_on(tokio::net::TcpListener::bind("127.0.0.1:0")).unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        tauri::async_runtime::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                tauri::async_runtime::spawn(http1::Builder::new().serve_connection(TokioIo::new(stream), service_fn(answer.clone())));
            }
        });
        (address, seen)
    }

    /// Auxin's address for `upstream`, and where the copies end up.
    fn pass_through(upstream: &str) -> (String, Arc<OtelState>) {
        let traces = Arc::new(OtelState::default());
        let port = block_on(async { Proxies::default().port_for(upstream, &traces) }).unwrap();
        (format!("http://127.0.0.1:{port}"), traces)
    }

    /// What a service gets back: no redirect followed, nothing unzipped.
    fn send(method: Method, url: String, headers: &[(&str, &str)], body: impl Into<reqwest::Body>) -> (u16, HeaderMap, Vec<u8>) {
        block_on(async {
            let mut req = Client::builder()
                .redirect(Policy::none())
                .no_proxy()
                .no_gzip()
                .no_brotli()
                .timeout(Duration::from_secs(10))
                .build()
                .unwrap()
                .request(method, url)
                .body(body);
            for (k, v) in headers {
                req = req.header(*k, *v);
            }
            let res = req.send().await.unwrap();
            (res.status().as_u16(), res.headers().clone(), res.bytes().await.unwrap().to_vec())
        })
    }

    /// The names of the copied spans, once there are `n`: copying isn't part of answering.
    fn shown(traces: &OtelState, n: usize) -> Vec<String> {
        for _ in 0..200 {
            if traces.status().spans >= n {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        traces.spans_for(&[TRACE_ID.into()]).into_iter().map(|s| s.name).collect()
    }

    fn gzip(text: &str) -> Vec<u8> {
        let mut gz = GzEncoder::new(Vec::new(), Compression::default());
        gz.write_all(text.as_bytes()).unwrap();
        gz.finish().unwrap()
    }

    /// Reads a request's headers off a bare connection.
    fn read_head(stream: &mut TcpStream) -> String {
        let mut head = Vec::new();
        while !head.ends_with(b"\r\n\r\n") {
            let mut byte = [0];
            stream.read_exact(&mut byte).unwrap();
            head.push(byte[0]);
        }
        String::from_utf8(head).unwrap().to_ascii_lowercase()
    }

    #[test]
    fn traces_are_shown_and_forwarded_byte_for_byte() {
        let (langfuse, seen) = langfuse(207, &[("content-type", "application/json"), ("x-request-id", "r1")], b"{\"partialSuccess\":{}}");
        let (auxin, traces) = pass_through(&langfuse);
        let zipped = gzip(EXPORT);
        let headers = [JSON, LOGIN, ("content-encoding", "gzip"), ("x-langfuse-sdk-name", "python")];
        let (status, answer, body) = send(Method::POST, format!("{auxin}{TRACES}"), &headers, zipped.clone());

        assert_eq!((status, answer["x-request-id"].to_str().unwrap(), body.as_slice()), (207, "r1", &b"{\"partialSuccess\":{}}"[..]));
        let seen = seen.lock().unwrap();
        let got = &seen[0];
        assert_eq!((seen.len(), &got.method, got.path.as_str()), (1, &Method::POST, TRACES));
        assert_eq!(got.body, zipped);
        for (k, v) in headers {
            assert_eq!(got.headers[k], v);
        }
        assert_eq!(got.headers["host"], langfuse.strip_prefix("http://").unwrap(), "a server that hosts several sites goes by this");
        assert_eq!(got.headers["content-length"], zipped.len().to_string());
        assert_eq!(shown(&traces, 2), ["plan", "ask"]);
        assert_eq!(traces.spans_for(&[TRACE_ID.into()])[0].service, "planner");
    }

    #[test]
    fn everything_else_is_forwarded_untouched() {
        // Bytes that aren't gzip, to show that nobody looked inside.
        let (langfuse, seen) = langfuse(404, &[("content-encoding", "gzip"), ("set-cookie", "a=1"), ("set-cookie", "b=2")], b"\x1f\x8bnot really gzip");
        // The address may have a path in front; the service is given it too, so it arrives as part of the request.
        let (auxin, traces) = pass_through(&format!("{langfuse}/tools/langfuse/"));
        let prompt = "/tools/langfuse/api/public/v2/prompts/team%2Fgreeting?label=production&x=a%20b";
        let (status, answer, body) = send(Method::GET, format!("{auxin}{prompt}"), &[LOGIN], "");
        assert_eq!((status, body.as_slice()), (404, &b"\x1f\x8bnot really gzip"[..]));
        assert_eq!(answer["content-encoding"], "gzip");
        assert_eq!(answer.get_all("set-cookie").iter().collect::<Vec<_>>(), ["a=1", "b=2"]);

        let score = r#"{"traceId":"t","name":"helpful","value":1}"#;
        send(Method::POST, format!("{auxin}/api/public/scores"), &[JSON, LOGIN], score);
        // The older SDKs' own format, which Auxin can't show.
        send(Method::POST, format!("{auxin}/api/public/ingestion"), &[JSON, LOGIN], r#"{"batch":[]}"#);
        send(Method::DELETE, format!("{auxin}/api/public/datasets/d/runs/r"), &[LOGIN], "");
        // Looking at a trace isn't sending one.
        send(Method::GET, format!("{auxin}{TRACES}"), &[LOGIN], "");

        let seen = seen.lock().unwrap();
        let got: Vec<(&str, &str, &[u8])> = seen.iter().map(|s| (s.method.as_str(), s.path.as_str(), &s.body[..])).collect();
        assert_eq!(
            got,
            [
                ("GET", prompt, &b""[..]),
                ("POST", "/api/public/scores", score.as_bytes()),
                ("POST", "/api/public/ingestion", b"{\"batch\":[]}"),
                ("DELETE", "/api/public/datasets/d/runs/r", b""),
                ("GET", TRACES, b""),
            ]
        );
        assert!(seen.iter().all(|s| s.headers["authorization"] == LOGIN.1));
        for added in ["accept-encoding", "transfer-encoding", "content-length"] {
            assert!(!seen[0].headers.contains_key(added), "the service didn't send {added}");
        }
        assert_eq!(traces.status().spans, 0);
    }

    #[test]
    fn a_trace_that_cannot_be_read_is_still_forwarded() {
        let (langfuse, seen) = langfuse(200, &[], b"ok");
        let (auxin, traces) = pass_through(&langfuse);
        let post = |headers: &[(&str, &str)], body: Vec<u8>| {
            let (status, _, answer) = send(Method::POST, format!("{auxin}{TRACES}"), headers, body.clone());
            assert_eq!((status, answer.as_slice()), (200, &b"ok"[..]));
            assert_eq!(seen.lock().unwrap().pop().unwrap().body, body);
        };
        post(&[PROTOBUF], vec![0xff; 3]);
        post(&[JSON], b"{\"resourceSpans\":5}".to_vec());
        post(&[JSON, ("content-encoding", "gzip")], b"not gzip".to_vec());
        post(&[], vec![]);
        // Valid, but more than Auxin reads. Another trace, so that it would count if it were copied.
        post(&[JSON], format!("{}{}", EXPORT.replace("5b8e", "ffff"), " ".repeat(8 * 1024 * 1024)).into_bytes());
        // By the time a later one is shown, the others would have been too.
        post(&[JSON], EXPORT.into());
        assert_eq!(shown(&traces, 2), ["plan", "ask"]);
        std::thread::sleep(Duration::from_millis(200));
        assert_eq!(traces.status().spans, 2);
    }

    #[test]
    fn half_a_trace_request_goes_nowhere() {
        let (langfuse, seen) = langfuse(200, &[], b"");
        let (auxin, traces) = pass_through(&langfuse);
        let mut s = TcpStream::connect(auxin.strip_prefix("http://").unwrap()).unwrap();
        // The service stops in the middle of sending.
        write!(s, "POST {TRACES} HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: 9999\r\n\r\n{EXPORT}").unwrap();
        drop(s);
        std::thread::sleep(Duration::from_millis(200));
        assert_eq!((seen.lock().unwrap().len(), traces.status().spans), (0, 0));
    }

    #[test]
    fn answering_does_not_wait_for_the_copy() {
        let (langfuse, _) = langfuse(200, &[], b"ok");
        let (auxin, traces) = pass_through(&langfuse);
        let held = traces.hold();
        assert_eq!(send(Method::POST, format!("{auxin}{TRACES}"), &[JSON], EXPORT).0, 200);
        drop(held);
        assert_eq!(shown(&traces, 2).len(), 2);
    }

    #[test]
    fn only_the_given_address_is_contacted() {
        let (other, other_seen) = langfuse(200, &[], b"");
        let to_other: &'static str = Box::leak(format!("{other}/elsewhere").into_boxed_str());
        let (langfuse, seen) = langfuse(302, Box::leak(Box::new([("location", to_other)])), b"moved");
        let (auxin, _) = pass_through(&langfuse);

        // The redirect is the service's to judge, as it is without Auxin.
        let (status, headers, body) = send(Method::GET, format!("{auxin}/api/public/health"), &[LOGIN], "");
        assert_eq!((status, headers["location"].to_str().unwrap(), body.as_slice()), (302, to_other, &b"moved"[..]));

        // Requests that name another host, in ways a URL can be joined wrongly.
        let other_host = other.strip_prefix("http://").unwrap();
        for target in [format!("//{other_host}/x"), format!("{other}/x"), format!("/@{other_host}/x")] {
            let mut s = TcpStream::connect(auxin.strip_prefix("http://").unwrap()).unwrap();
            write!(s, "GET {target} HTTP/1.1\r\nHost: {other_host}\r\nConnection: close\r\n\r\n").unwrap();
            let mut answer = String::new();
            s.read_to_string(&mut answer).unwrap();
            assert!(answer.starts_with("HTTP/1.1 302"), "{target}: {answer}");
        }
        assert_eq!(seen.lock().unwrap().len(), 4);
        assert_eq!(other_seen.lock().unwrap().len(), 0);
    }

    #[test]
    fn a_web_page_whose_name_leads_here_is_refused() {
        // Browsers send no Origin with a GET to the page's own address, and to them this is one.
        let (langfuse, seen) = langfuse(200, &[], b"private");
        let (auxin, _) = pass_through(&langfuse);
        let port = auxin.rsplit_once(':').unwrap().1;
        let get = |host: &str| {
            let mut s = TcpStream::connect(auxin.strip_prefix("http://").unwrap()).unwrap();
            write!(s, "GET /api/public/health HTTP/1.1\r\n{host}Connection: close\r\n\r\n").unwrap();
            let mut answer = String::new();
            s.read_to_string(&mut answer).unwrap();
            answer
        };
        for host in ["evil.example", "127.0.0.1.evil.example", "localhost.evil.example", "evil.example:80@127.0.0.1.evil.example"] {
            let answer = get(&format!("Host: {host}:{port}\r\n"));
            assert!(answer.starts_with("HTTP/1.1 403") && !answer.contains("private"), "{host}: {answer}");
        }
        assert!(get("").starts_with("HTTP/1.1 403"));
        assert_eq!(seen.lock().unwrap().len(), 0);
        for host in [format!("127.0.0.1:{port}"), format!("localhost:{port}"), "127.0.0.1".into()] {
            assert!(get(&format!("Host: {host}\r\n")).starts_with("HTTP/1.1 200"), "{host}");
        }
    }

    #[test]
    fn when_langfuse_is_down_the_trace_is_shown_and_the_service_is_told_why() {
        let gone = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap();
        let (auxin, traces) = pass_through(&format!("http://user:hunter2@{gone}"));
        let post = || send(Method::POST, format!("{auxin}{TRACES}?key=sk-test"), &[JSON, LOGIN], EXPORT);
        let (status, _, body) = post();
        let body = String::from_utf8(body).unwrap();
        assert_eq!(status, 502);
        assert!(body.contains(&format!("http://{gone}: ")) && body.to_lowercase().contains("refused"), "{body}");
        assert!(!body.contains("hunter2") && !body.contains("sk-test") && !body.contains("cGst"), "{body}");
        assert_eq!(shown(&traces, 2), ["plan", "ask"]);

        // SDKs send a failed batch again, which is still the same two spans.
        post();
        std::thread::sleep(Duration::from_millis(200));
        assert_eq!(traces.status().spans, 2);
    }

    #[test]
    fn an_https_address_is_never_contacted_in_the_clear() {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = server.local_addr().unwrap();
        let first = std::thread::spawn(move || {
            let mut byte = [0];
            server.accept().unwrap().0.read_exact(&mut byte).unwrap();
            byte[0]
        });
        let (auxin, _) = pass_through(&format!("https://{address}"));
        assert_eq!(send(Method::GET, format!("{auxin}/"), &[LOGIN], "").0, 502);
        assert_eq!(first.join().unwrap(), 0x16, "a TLS handshake");
    }

    #[test]
    fn web_pages_cannot_use_it() {
        let (langfuse, seen) = langfuse(200, &[], b"");
        let (auxin, traces) = pass_through(&langfuse);
        let evil = ("origin", "https://evil.example");
        assert_eq!(send(Method::POST, format!("{auxin}{TRACES}"), &[JSON, evil], EXPORT).0, 403);
        assert_eq!(send(Method::GET, format!("{auxin}/api/public/traces"), &[evil], "").0, 403);

        // The SDKs build links to a trace on their address. Opened in a browser, they lead to the real Langfuse.
        let (status, headers, _) = send(Method::GET, format!("{auxin}/project/p/traces/t?a=1"), &[("sec-fetch-mode", "navigate")], "");
        assert_eq!((status, headers["location"].to_str().unwrap()), (307, format!("{langfuse}/project/p/traces/t?a=1").as_str()));
        assert_eq!(seen.lock().unwrap().len(), 0);
        assert_eq!(traces.status().spans, 0);
    }

    #[test]
    fn headers_about_the_connection_stay_on_their_side() {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let (auxin, _) = pass_through(&format!("http://{}", server.local_addr().unwrap()));
        let head = std::thread::spawn(move || {
            let mut s = server.accept().unwrap().0;
            let head = read_head(&mut s);
            s.write_all(
                b"HTTP/1.1 200 OK\r\nConnection: keep-alive, X-Theirs\r\nX-Theirs: 1\r\nKeep-Alive: timeout=5\r\nX-Kept: 1\r\nContent-Length: 2\r\n\r\nok",
            )
            .unwrap();
            head
        });
        let mut s = TcpStream::connect(auxin.strip_prefix("http://").unwrap()).unwrap();
        let request = "GET /x HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close, X-Mine\r\nX-Mine: 1\r\nTE: trailers\r\nUpgrade: h2c\r\nX-Kept: 1\r\n\r\n";
        s.write_all(request.as_bytes()).unwrap();
        let mut answer = String::new();
        s.read_to_string(&mut answer).unwrap();
        let answer = answer.to_ascii_lowercase();
        let head = head.join().unwrap();
        for gone in ["x-mine", "te:", "upgrade", "connection: close"] {
            assert!(!head.contains(gone), "{gone} in {head}");
        }
        for gone in ["x-theirs", "keep-alive"] {
            assert!(!answer.contains(gone), "{gone} in {answer}");
        }
        assert!(head.contains("x-kept: 1") && answer.contains("x-kept: 1") && answer.ends_with("\r\n\r\nok"), "{head}{answer}");
    }

    /// Prompts streamed from a playground, or a large media upload: neither side waits for the whole body.
    #[test]
    fn bodies_are_streamed_both_ways() {
        const WAIT: Duration = Duration::from_secs(5);
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let (auxin, _) = pass_through(&format!("http://{}", server.local_addr().unwrap()));
        let (half_arrived, on_half) = mpsc::channel();
        let (half_read, on_read) = mpsc::channel();
        let upstream = std::thread::spawn(move || {
            let mut s = server.accept().unwrap().0;
            s.set_read_timeout(Some(WAIT)).unwrap();
            read_head(&mut s);
            let mut half = [0; 5];
            s.read_exact(&mut half).unwrap();
            half_arrived.send(half).unwrap();
            s.read_exact(&mut half).unwrap();
            s.write_all(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nfirst\r\n").unwrap();
            on_read.recv_timeout(WAIT).unwrap();
            s.write_all(b"6\r\nsecond\r\n0\r\n\r\n").unwrap();
        });
        let mut s = TcpStream::connect(auxin.strip_prefix("http://").unwrap()).unwrap();
        s.set_read_timeout(Some(WAIT)).unwrap();
        s.write_all(b"POST /upload HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\nContent-Length: 10\r\n\r\nhello").unwrap();
        assert_eq!(&on_half.recv_timeout(WAIT).unwrap(), b"hello");
        s.write_all(b"world").unwrap();
        read_head(&mut s);
        let mut first = [0; 10];
        s.read_exact(&mut first).unwrap();
        assert_eq!(&first, b"5\r\nfirst\r\n");
        half_read.send(()).unwrap();
        let mut rest = String::new();
        s.read_to_string(&mut rest).unwrap();
        assert!(rest.contains("second"), "{rest}");
        upstream.join().unwrap();
    }

    #[test]
    fn each_address_gets_one_port() {
        let proxies = Proxies::default();
        let traces = Arc::new(OtelState::default());
        let port = |address: &str| block_on(async { proxies.port_for(address, &traces) });
        let one = port("http://langfuse.example").unwrap();
        assert_eq!(port("http://langfuse.example/"), Ok(one));
        assert_eq!(port("http://user:pw@Langfuse.example:80/base"), Ok(one));
        assert_ne!(port("https://langfuse.example"), Ok(one));
        assert_ne!(port("http://langfuse.example:3000"), Ok(one));

        for bad in ["", "langfuse.example", "localhost:3000", "file:///etc/passwd", "ftp://user:hunter2@langfuse.example"] {
            let why = port(bad).unwrap_err();
            assert!(why.contains("http://") && !why.contains("hunter2"), "{bad}: {why}");
        }
    }
}
