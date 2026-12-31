//! Supabase PostgREST `RemoteSyncPort` implementation respecting RLS and `sync_seq` ordering.

use std::sync::Arc;

use kaizen_app::{AppError, ClockPort, RemoteSyncPort, RemoteSyncRecord};
use kaizen_domain::SyncTable;
use serde_json::Value;

use crate::auth::SupabaseAuthAdapter;
use crate::codec::{postgrest_json_to_remote_record, record_to_postgrest_json};
use crate::config::SupabaseConfig;
use crate::transport::{HttpMethod, HttpRequest, HttpTransport, SessionStore};

fn map_postgrest_error(table: SyncTable, status: u16, body: &str) -> AppError {
    let parsed: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    let code = parsed
        .get("code")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let message = parsed
        .get("message")
        .and_then(Value::as_str)
        .unwrap_or(body)
        .to_owned();
    let details = parsed.get("details").and_then(Value::as_str).unwrap_or("");
    let hint = parsed.get("hint").and_then(Value::as_str).unwrap_or("");

    let mut full_detail = message.clone();
    if !code.is_empty() {
        full_detail = format!("[{code}] {full_detail}");
    }
    if !details.is_empty() {
        full_detail = format!("{full_detail} (details: {details})");
    }
    if !hint.is_empty() {
        full_detail = format!("{full_detail} (hint: {hint})");
    }

    if status == 401 {
        return AppError::Auth {
            status,
            code,
            message: full_detail,
        };
    }
    if code == "23503" {
        return AppError::ForeignKeyViolation {
            table,
            detail: full_detail,
        };
    }
    if status == 429 || status >= 500 {
        return AppError::Network(format!(
            "PostgREST HTTP {status} on {}: {full_detail}",
            table.as_str()
        ));
    }
    AppError::Sync(format!(
        "PostgREST HTTP {status} on {}: {full_detail}",
        table.as_str()
    ))
}

/// PostgREST sync adapter sharing [`SupabaseAuthAdapter`] for bearer token retrieval.
pub struct SupabaseSyncAdapter<T, S, K> {
    config: SupabaseConfig,
    transport: T,
    auth: Arc<SupabaseAuthAdapter<T, S>>,
    clock: K,
}

impl<T, S, K> SupabaseSyncAdapter<T, S, K>
where
    T: HttpTransport,
    S: SessionStore,
    K: ClockPort,
{
    pub fn new(
        config: SupabaseConfig,
        transport: T,
        auth: Arc<SupabaseAuthAdapter<T, S>>,
        clock: K,
    ) -> Self {
        Self {
            config,
            transport,
            auth,
            clock,
        }
    }
}

impl<T, S, K> RemoteSyncPort for SupabaseSyncAdapter<T, S, K>
where
    T: HttpTransport,
    S: SessionStore,
    K: ClockPort,
{
    async fn upsert(&self, table: SyncTable, rows: Vec<RemoteSyncRecord>) -> Result<(), AppError> {
        if rows.is_empty() {
            return Ok(());
        }
        let (user_id, access_token) = self.auth.require_access_token(self.clock.now_ms()).await?;

        let mut payload = Vec::with_capacity(rows.len());
        for mut item in rows {
            item.record.meta_mut().user_id = Some(user_id.clone());
            payload.push(record_to_postgrest_json(&item.record)?);
        }
        let body = serde_json::to_string(&payload)
            .map_err(|e| AppError::Sync(format!("failed encoding upsert payload: {e}")))?;

        let url = self.config.rest_url(&format!(
            "{}?on_conflict={}",
            table.as_str(),
            table.remote_conflict_target()
        ));
        let req = HttpRequest {
            method: HttpMethod::Post,
            url,
            headers: vec![
                ("apikey".to_owned(), self.config.api_key.clone()),
                ("Authorization".to_owned(), format!("Bearer {access_token}")),
                ("Content-Type".to_owned(), "application/json".to_owned()),
                (
                    "Prefer".to_owned(),
                    "resolution=merge-duplicates,return=minimal".to_owned(),
                ),
            ],
            body: Some(body),
        };
        let res = self.transport.send(req).await?;
        if !(200..300).contains(&res.status) {
            return Err(map_postgrest_error(table, res.status, &res.body));
        }
        Ok(())
    }

    async fn pull(
        &self,
        table: SyncTable,
        since_sync_seq: i64,
        limit: usize,
    ) -> Result<Vec<RemoteSyncRecord>, AppError> {
        let (_, access_token) = self.auth.require_access_token(self.clock.now_ms()).await?;
        let url = self.config.rest_url(&format!(
            "{}?select=*&sync_seq=gt.{since_sync_seq}&order=sync_seq.asc&limit={limit}",
            table.as_str()
        ));
        let req = HttpRequest {
            method: HttpMethod::Get,
            url,
            headers: vec![
                ("apikey".to_owned(), self.config.api_key.clone()),
                ("Authorization".to_owned(), format!("Bearer {access_token}")),
                ("Accept".to_owned(), "application/json".to_owned()),
            ],
            body: None,
        };
        let res = self.transport.send(req).await?;
        if !(200..300).contains(&res.status) {
            return Err(map_postgrest_error(table, res.status, &res.body));
        }

        let parsed: Value = serde_json::from_str(&res.body)
            .map_err(|e| AppError::Sync(format!("invalid JSON from PostgREST pull: {e}")))?;
        let items = parsed.as_array().ok_or_else(|| {
            AppError::Sync(format!(
                "expected JSON array from PostgREST pull for {}",
                table.as_str()
            ))
        })?;

        let mut out = Vec::with_capacity(items.len());
        let mut prev_seq: Option<i64> = None;
        for item in items {
            let rec = postgrest_json_to_remote_record(table, item)?;
            if let Some(prev) = prev_seq
                && rec.sync_seq < prev
            {
                return Err(AppError::Sync(format!(
                    "PostgREST pull returned out-of-order sync_seq for {} ({} after {prev})",
                    table.as_str(),
                    rec.sync_seq
                )));
            }
            prev_seq = Some(rec.sync_seq);
            out.push(rec);
        }
        Ok(out)
    }
}
