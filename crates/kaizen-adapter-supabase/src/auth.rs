//! Supabase GoTrue `AuthPort` implementation with safe single-use refresh token handling.

use std::sync::{Arc, Mutex};

use kaizen_app::{AppError, AuthPort, AuthSession, AuthUser};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::config::SupabaseConfig;
use crate::transport::{HttpMethod, HttpRequest, HttpTransport, SessionStore};

const ENDED_REFRESH_CODES: &[&str] = &[
    "refresh_token_not_found",
    "refresh_token_already_used",
    "session_not_found",
    "session_expired",
];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
struct StoredSession {
    project_url: String,
    access_token: String,
    refresh_token: String,
    expires_in: i64,
    expires_at_sec: i64,
    user_id: String,
    email: Option<String>,
}

impl StoredSession {
    fn to_auth_session(&self) -> AuthSession {
        AuthSession {
            access_token: self.access_token.clone(),
            refresh_token: self.refresh_token.clone(),
            expires_at_sec: self.expires_at_sec,
            user: AuthUser {
                id: self.user_id.clone(),
                email: self.email.clone(),
            },
        }
    }

    fn is_refresh_due(&self, now_ms: i64) -> bool {
        let lead_ms = 300_000i64.min(self.expires_in.saturating_mul(250));
        self.expires_at_sec
            .saturating_mul(1000)
            .saturating_sub(now_ms)
            <= lead_ms
    }

    fn is_access_token_alive(&self, now_ms: i64) -> bool {
        self.expires_at_sec.saturating_mul(1000) > now_ms
    }
}

fn parse_auth_error(status: u16, body: &str) -> AppError {
    let parsed: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    let code = parsed
        .get("error_code")
        .and_then(Value::as_str)
        .or_else(|| parsed.get("error").and_then(Value::as_str))
        .unwrap_or("")
        .to_owned();
    let message = parsed
        .get("msg")
        .and_then(Value::as_str)
        .or_else(|| parsed.get("message").and_then(Value::as_str))
        .or_else(|| parsed.get("error_description").and_then(Value::as_str))
        .map(str::to_owned)
        .unwrap_or_else(|| format!("auth request returned HTTP {status}"));
    AppError::Auth {
        status,
        code,
        message,
    }
}

fn parse_session_reply(
    project_url: &str,
    status: u16,
    body: &str,
    now_ms: i64,
) -> Result<StoredSession, AppError> {
    let parsed: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    let access_token = parsed
        .get("access_token")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty());
    let refresh_token = parsed
        .get("refresh_token")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty());
    let expires_in = parsed.get("expires_in").and_then(Value::as_i64);
    let user = parsed.get("user").and_then(Value::as_object);
    let user_id = user
        .and_then(|u| u.get("id"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty());
    let email = user
        .and_then(|u| u.get("email"))
        .and_then(Value::as_str)
        .map(str::to_owned);

    match (access_token, refresh_token, expires_in, user_id) {
        (Some(at), Some(rt), Some(ei), Some(uid)) if ei > 0 => Ok(StoredSession {
            project_url: project_url.to_owned(),
            access_token: at.to_owned(),
            refresh_token: rt.to_owned(),
            expires_in: ei,
            expires_at_sec: now_ms.div_euclid(1000) + ei,
            user_id: uid.to_owned(),
            email,
        }),
        _ => Err(AppError::Auth {
            status,
            code: "bad_session".to_owned(),
            message: "auth endpoint returned an incomplete session payload".to_owned(),
        }),
    }
}

struct RefreshGuard(Arc<Mutex<bool>>);

impl Drop for RefreshGuard {
    fn drop(&mut self) {
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = false;
    }
}

/// GoTrue authentication adapter keeping single-flight refresh state safely off `.await`.
#[derive(Clone)]
pub struct SupabaseAuthAdapter<T, S> {
    config: SupabaseConfig,
    transport: T,
    store: S,
    refresh_in_flight: Arc<Mutex<bool>>,
}

impl<T, S> SupabaseAuthAdapter<T, S>
where
    T: HttpTransport,
    S: SessionStore,
{
    pub fn new(config: SupabaseConfig, transport: T, store: S) -> Self {
        Self {
            config,
            transport,
            store,
            refresh_in_flight: Arc::new(Mutex::new(false)),
        }
    }

    fn load_matching_session(&self) -> Result<Option<StoredSession>, AppError> {
        let Some(raw) = self.store.load()? else {
            return Ok(None);
        };
        let Ok(parsed) = serde_json::from_str::<StoredSession>(&raw) else {
            return Ok(None);
        };
        if parsed.project_url != self.config.project_url {
            return Ok(None);
        }
        Ok(Some(parsed))
    }

    fn save_session(&self, session: &StoredSession) -> Result<(), AppError> {
        let encoded = serde_json::to_string(session)
            .map_err(|e| AppError::Sync(format!("failed serializing session: {e}")))?;
        self.store.save(&encoded)
    }

    async fn post_auth(
        &self,
        path: &str,
        body: Value,
        bearer: &str,
    ) -> Result<(u16, String), AppError> {
        let req = HttpRequest {
            method: HttpMethod::Post,
            url: self.config.auth_url(path),
            headers: vec![
                ("apikey".to_owned(), self.config.api_key.clone()),
                ("Authorization".to_owned(), format!("Bearer {bearer}")),
                ("Content-Type".to_owned(), "application/json".to_owned()),
            ],
            body: Some(body.to_string()),
        };
        let res = self.transport.send(req).await?;
        Ok((res.status, res.body))
    }

    /// Returns `(user_id, access_token)` for authenticated PostgREST calls, refreshing if near expiry.
    pub async fn require_access_token(&self, now_ms: i64) -> Result<(String, String), AppError> {
        match self.current_session(now_ms).await? {
            Some(s) => Ok((s.user.id, s.access_token)),
            None => Err(AppError::Unauthenticated),
        }
    }

    async fn refresh_once(
        &self,
        cached: StoredSession,
        now_ms: i64,
    ) -> Result<Option<AuthSession>, AppError> {
        // Single-flight guard: avoid racing two refresh requests with the same single-use token.
        let acquired = {
            let mut flag = self
                .refresh_in_flight
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if *flag {
                false
            } else {
                *flag = true;
                true
            }
        };
        if !acquired {
            // Another refresh is already running; return cached session if still valid.
            return if cached.is_access_token_alive(now_ms) {
                Ok(Some(cached.to_auth_session()))
            } else {
                Err(AppError::Network(
                    "token refresh already in flight".to_owned(),
                ))
            };
        }

        let _guard = RefreshGuard(Arc::clone(&self.refresh_in_flight));
        let outcome = self
            .post_auth(
                "token?grant_type=refresh_token",
                json!({ "refresh_token": cached.refresh_token }),
                &self.config.api_key,
            )
            .await;

        match outcome {
            Ok((status, body)) if (200..300).contains(&status) => {
                let refreshed =
                    parse_session_reply(&self.config.project_url, status, &body, now_ms)?;
                self.save_session(&refreshed)?;
                Ok(Some(refreshed.to_auth_session()))
            }
            Ok((status, body)) => {
                let err = parse_auth_error(status, &body);
                if let AppError::Auth { code, .. } = &err
                    && ENDED_REFRESH_CODES.contains(&code.as_str())
                {
                    self.store.clear()?;
                    return Ok(None);
                }
                Err(err)
            }
            // NEVER blindly retry a rotating refresh_token or wipe the session on transport failure.
            Err(net_err) => {
                if cached.is_access_token_alive(now_ms) {
                    Ok(Some(cached.to_auth_session()))
                } else {
                    Err(net_err)
                }
            }
        }
    }
}

impl<T, S> AuthPort for SupabaseAuthAdapter<T, S>
where
    T: HttpTransport,
    S: SessionStore,
{
    async fn current_session(&self, now_ms: i64) -> Result<Option<AuthSession>, AppError> {
        let Some(cached) = self.load_matching_session()? else {
            return Ok(None);
        };
        if !cached.is_refresh_due(now_ms) {
            return Ok(Some(cached.to_auth_session()));
        }
        self.refresh_once(cached, now_ms).await
    }

    async fn sign_in_with_password(
        &self,
        email: &str,
        password: &str,
        now_ms: i64,
    ) -> Result<AuthSession, AppError> {
        let clean = email.trim();
        if clean.is_empty() || !clean.contains('@') {
            return Err(AppError::Auth {
                status: 400,
                code: "invalid_email".to_owned(),
                message: "Enter a valid email address.".to_owned(),
            });
        }
        if password.is_empty() {
            return Err(AppError::Auth {
                status: 400,
                code: "empty_password".to_owned(),
                message: "Enter your password.".to_owned(),
            });
        }

        let (status, body) = self
            .post_auth(
                "token?grant_type=password",
                json!({ "email": clean, "password": password }),
                &self.config.api_key,
            )
            .await?;
        if !(200..300).contains(&status) {
            return Err(parse_auth_error(status, &body));
        }
        let session = parse_session_reply(&self.config.project_url, status, &body, now_ms)?;
        self.save_session(&session)?;
        Ok(session.to_auth_session())
    }

    async fn sign_out(&self, _now_ms: i64) -> Result<(), AppError> {
        let cached = self.load_matching_session().ok().flatten();
        // Always clear local session before attempting remote revocation.
        self.store.clear()?;
        if let Some(session) = cached {
            let _ = self
                .post_auth("logout?scope=local", json!({}), &session.access_token)
                .await;
        }
        Ok(())
    }
}
