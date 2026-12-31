#![cfg(feature = "native-http")]
//! Loopback HTTP integration tests for `UreqHttpTransport` (no external network access).

use std::io::{Read, Write};
use std::net::TcpListener;
use std::thread;

use kaizen_adapter_supabase::transport::native_http::UreqHttpTransport;
use kaizen_adapter_supabase::{HttpMethod, HttpRequest, HttpTransport};
use kaizen_app::memory::block_on_ready;

fn serve_once(status_line: &str, body: &'static str) -> (String, thread::JoinHandle<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let status = status_line.to_owned();
    let handle = thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut received = Vec::new();
        let mut buf = [0u8; 4096];
        loop {
            let n = stream.read(&mut buf).unwrap();
            if n == 0 {
                break;
            }
            received.extend_from_slice(&buf[..n]);
            let text = String::from_utf8_lossy(&received);
            if let Some(hdr_end) = text.find("\r\n\r\n") {
                let body_start = hdr_end + 4;
                let content_len: usize = text[..hdr_end]
                    .lines()
                    .find_map(|line| {
                        let (k, v) = line.split_once(':')?;
                        k.eq_ignore_ascii_case("content-length")
                            .then(|| v.trim().parse().ok())
                            .flatten()
                    })
                    .unwrap_or(0);
                if received.len() >= body_start + content_len {
                    break;
                }
            }
        }
        let response = format!(
            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        stream.write_all(response.as_bytes()).unwrap();
        String::from_utf8_lossy(&received).into_owned()
    });
    (format!("http://{addr}/rest/v1/goal_areas"), handle)
}

#[test]
fn ureq_transport_handles_get_post_and_error_statuses_without_panicking() {
    let transport = UreqHttpTransport::new();

    // 200 GET
    let (url, h) = serve_once("200 OK", r#"[{"id":"a1"}]"#);
    let res = block_on_ready(transport.send(HttpRequest {
        method: HttpMethod::Get,
        url,
        headers: vec![("apikey".to_owned(), "pub".to_owned())],
        body: None,
    }))
    .unwrap();
    assert_eq!(res.status, 200);
    assert_eq!(res.body, r#"[{"id":"a1"}]"#);
    let raw_req = h.join().unwrap();
    assert!(raw_req.starts_with("GET /rest/v1/goal_areas HTTP/1.1"));
    assert!(raw_req.to_ascii_lowercase().contains("apikey: pub"));

    // 201 POST
    let (url, h) = serve_once("201 Created", "");
    let res = block_on_ready(transport.send(HttpRequest {
        method: HttpMethod::Post,
        url,
        headers: vec![
            ("Content-Type".to_owned(), "application/json".to_owned()),
            (
                "Prefer".to_owned(),
                "resolution=merge-duplicates,return=minimal".to_owned(),
            ),
        ],
        body: Some(r#"[{"id":"a1"}]"#.to_owned()),
    }))
    .unwrap();
    assert_eq!(res.status, 201);
    let raw_post = h.join().unwrap();
    assert!(raw_post.starts_with("POST /rest/v1/goal_areas HTTP/1.1"));
    assert!(raw_post.contains(r#"[{"id":"a1"}]"#));

    // Non-2xx statuses are returned cleanly (http_status_as_error = false).
    for (line, code, body) in [
        ("401 Unauthorized", 401u16, r#"{"code":"PGRST301"}"#),
        ("409 Conflict", 409u16, r#"{"code":"23503"}"#),
        ("503 Service Unavailable", 503u16, r#"{"message":"down"}"#),
    ] {
        let (url, h) = serve_once(line, body);
        let res = block_on_ready(transport.send(HttpRequest {
            method: HttpMethod::Get,
            url,
            headers: vec![],
            body: None,
        }))
        .unwrap();
        assert_eq!(res.status, code);
        assert_eq!(res.body, body);
        h.join().unwrap();
    }
}
