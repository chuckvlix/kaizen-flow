//! Transport-agnostic HTTP and session storage traits plus optional `ureq` native backend.

use std::future::Future;
use std::sync::{Arc, Mutex};

use kaizen_app::{AppError, MaybeSend, MaybeSync};

/// HTTP verb used by PostgREST and GoTrue requests.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HttpMethod {
    Get,
    Post,
}

/// Outgoing HTTP request produced by Supabase adapters.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HttpRequest {
    pub method: HttpMethod,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Option<String>,
}

/// Raw HTTP response returned by an [`HttpTransport`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HttpResponse {
    pub status: u16,
    pub body: String,
}

/// Injectable HTTP transport (browser `fetch` in WASM, `ureq` on native Android).
pub trait HttpTransport: MaybeSend + MaybeSync {
    fn send(
        &self,
        req: HttpRequest,
    ) -> impl Future<Output = Result<HttpResponse, AppError>> + MaybeSend;
}

/// Injectable persistent storage for serialized GoTrue sessions (Keystore/Prefs on Android, storage on Web).
pub trait SessionStore: MaybeSend + MaybeSync {
    fn load(&self) -> Result<Option<String>, AppError>;
    fn save(&self, raw: &str) -> Result<(), AppError>;
    fn clear(&self) -> Result<(), AppError>;
}

/// Thread-safe in-memory [`SessionStore`] for tests and ephemeral sessions.
#[derive(Clone, Default)]
pub struct InMemorySessionStore {
    raw: Arc<Mutex<Option<String>>>,
}

impl InMemorySessionStore {
    pub fn new() -> Self {
        Self::default()
    }
}

impl SessionStore for InMemorySessionStore {
    fn load(&self) -> Result<Option<String>, AppError> {
        Ok(self.raw.lock().unwrap_or_else(|e| e.into_inner()).clone())
    }

    fn save(&self, raw: &str) -> Result<(), AppError> {
        *self.raw.lock().unwrap_or_else(|e| e.into_inner()) = Some(raw.to_owned());
        Ok(())
    }

    fn clear(&self) -> Result<(), AppError> {
        *self.raw.lock().unwrap_or_else(|e| e.into_inner()) = None;
        Ok(())
    }
}

/// Optional blocking native HTTP transport backed by `ureq`.
#[cfg(feature = "native-http")]
pub mod native_http {
    use std::time::Duration;

    use kaizen_app::AppError;
    use ureq::Agent;

    use super::{HttpMethod, HttpRequest, HttpResponse, HttpTransport};

    /// Native [`HttpTransport`] implementation using `ureq::Agent` with a 30s global timeout.
    #[derive(Clone)]
    pub struct UreqHttpTransport {
        agent: Agent,
    }

    impl UreqHttpTransport {
        pub fn new() -> Self {
            Self::with_timeout(Duration::from_secs(30))
        }

        pub fn with_timeout(timeout: Duration) -> Self {
            let config = Agent::config_builder()
                .timeout_global(Some(timeout))
                .http_status_as_error(false)
                .build();
            Self {
                agent: config.into(),
            }
        }

        fn send_blocking(&self, req: HttpRequest) -> Result<HttpResponse, AppError> {
            let result = match req.method {
                HttpMethod::Get => {
                    let mut builder = self.agent.get(&req.url);
                    for (k, v) in &req.headers {
                        builder = builder.header(k.as_str(), v.as_str());
                    }
                    builder.call()
                }
                HttpMethod::Post => {
                    let mut builder = self.agent.post(&req.url);
                    for (k, v) in &req.headers {
                        builder = builder.header(k.as_str(), v.as_str());
                    }
                    let body = req.body.unwrap_or_default();
                    builder.send(body)
                }
            };

            let mut response = result.map_err(|e| AppError::Network(e.to_string()))?;
            let status = response.status().as_u16();
            let body = response
                .body_mut()
                .read_to_string()
                .map_err(|e| AppError::Network(format!("failed reading response body: {e}")))?;
            Ok(HttpResponse { status, body })
        }
    }

    impl Default for UreqHttpTransport {
        fn default() -> Self {
            Self::new()
        }
    }

    impl HttpTransport for UreqHttpTransport {
        async fn send(&self, req: HttpRequest) -> Result<HttpResponse, AppError> {
            self.send_blocking(req)
        }
    }
}
