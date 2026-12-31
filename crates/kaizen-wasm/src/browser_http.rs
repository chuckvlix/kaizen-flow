//! Browser `fetch`, `localStorage`, clock, UUID, and sync-event callback adapters (`wasm32`).

use kaizen_adapter_supabase::{HttpMethod, HttpRequest, HttpResponse, HttpTransport, SessionStore};
use kaizen_app::AppError;
use kaizen_app::ports::{ClockPort, IdGeneratorPort, SyncEvent, SyncEventSink};
use wasm_bindgen::JsCast;
use wasm_bindgen::prelude::*;
use wasm_bindgen_futures::JsFuture;
use web_sys::{Headers, Request, RequestInit, Response};

use crate::dto::SyncEventDto;

const SESSION_KEY: &str = "kaizen.supabase.session";

fn js_msg(err: JsValue, fallback: &str) -> String {
    err.as_string()
        .or_else(|| {
            js_sys::JSON::stringify(&err)
                .ok()
                .and_then(|s| s.as_string())
        })
        .unwrap_or_else(|| fallback.to_owned())
}

/// Browser `fetch` implementation of [`HttpTransport`].
#[derive(Clone, Default)]
pub struct FetchHttpTransport;

impl HttpTransport for FetchHttpTransport {
    async fn send(&self, req: HttpRequest) -> Result<HttpResponse, AppError> {
        let window =
            web_sys::window().ok_or_else(|| AppError::Network("window unavailable".to_owned()))?;
        let init = RequestInit::new();
        init.set_method(match req.method {
            HttpMethod::Get => "GET",
            HttpMethod::Post => "POST",
        });

        let headers = Headers::new().map_err(|e| AppError::Network(js_msg(e, "headers error")))?;
        for (k, v) in &req.headers {
            headers
                .set(k, v)
                .map_err(|e| AppError::Network(js_msg(e, "header set error")))?;
        }
        init.set_headers(&headers);

        if let Some(body) = req.body {
            init.set_body(&JsValue::from_str(&body));
        }

        let request = Request::new_with_str_and_init(&req.url, &init)
            .map_err(|e| AppError::Network(js_msg(e, "request build error")))?;
        let resp_val = JsFuture::from(window.fetch_with_request(&request))
            .await
            .map_err(|e| AppError::Network(js_msg(e, "fetch failed")))?;
        let response: Response = resp_val
            .dyn_into()
            .map_err(|e| AppError::Network(js_msg(e, "invalid Response object")))?;
        let status = response.status();
        let text_promise = response
            .text()
            .map_err(|e| AppError::Network(js_msg(e, "response.text() failed")))?;
        let body = JsFuture::from(text_promise)
            .await
            .map_err(|e| AppError::Network(js_msg(e, "failed reading response text")))?
            .as_string()
            .unwrap_or_default();

        Ok(HttpResponse { status, body })
    }
}

/// Browser `localStorage` implementation of [`SessionStore`].
#[derive(Clone, Default)]
pub struct LocalStorageSessionStore;

impl SessionStore for LocalStorageSessionStore {
    fn load(&self) -> Result<Option<String>, AppError> {
        let Some(window) = web_sys::window() else {
            return Ok(None);
        };
        let storage = window
            .local_storage()
            .map_err(|e| AppError::Storage(js_msg(e, "localStorage access denied")))?;
        match storage {
            Some(s) => s
                .get_item(SESSION_KEY)
                .map_err(|e| AppError::Storage(js_msg(e, "localStorage.getItem failed"))),
            None => Ok(None),
        }
    }

    fn save(&self, raw: &str) -> Result<(), AppError> {
        let window =
            web_sys::window().ok_or_else(|| AppError::Storage("window unavailable".to_owned()))?;
        let storage = window
            .local_storage()
            .map_err(|e| AppError::Storage(js_msg(e, "localStorage access denied")))?
            .ok_or_else(|| AppError::Storage("localStorage unavailable".to_owned()))?;
        storage
            .set_item(SESSION_KEY, raw)
            .map_err(|e| AppError::Storage(js_msg(e, "localStorage.setItem failed")))
    }

    fn clear(&self) -> Result<(), AppError> {
        let Some(window) = web_sys::window() else {
            return Ok(());
        };
        if let Ok(Some(storage)) = window.local_storage() {
            let _ = storage.remove_item(SESSION_KEY);
        }
        Ok(())
    }
}

/// Browser wall clock backed by `Date.now()`.
#[derive(Clone, Default)]
pub struct BrowserClock;

impl ClockPort for BrowserClock {
    fn now_ms(&self) -> i64 {
        js_sys::Date::now() as i64
    }
}

/// Browser cryptographically random UUID v4 generator via `crypto.randomUUID()`.
#[derive(Clone, Default)]
pub struct BrowserUuidGenerator;

impl IdGeneratorPort for BrowserUuidGenerator {
    fn next_id(&self) -> String {
        web_sys::window()
            .and_then(|w| w.crypto().ok())
            .map(|c| c.random_uuid())
            .unwrap_or_else(|| format!("tmp-{}", js_sys::Date::now() as u64))
    }
}

/// Optional JS callback sink emitting serialized [`SyncEventDto`] JSON payloads.
#[derive(Clone, Default)]
pub struct CallbackEventSink {
    callback: Option<js_sys::Function>,
}

impl CallbackEventSink {
    pub fn new(callback: Option<js_sys::Function>) -> Self {
        Self { callback }
    }
}

impl SyncEventSink for CallbackEventSink {
    fn emit(&self, event: SyncEvent) {
        let Some(cb) = &self.callback else {
            return;
        };
        let dto = SyncEventDto::from(event);
        if let Ok(encoded) = serde_json::to_string(&dto)
            && let Ok(js_val) = js_sys::JSON::parse(&encoded)
        {
            let _ = cb.call1(&JsValue::UNDEFINED, &js_val);
        }
    }
}
