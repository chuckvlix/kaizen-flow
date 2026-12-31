//! Full-stack wiring test: real `SqliteStorage` + real `SupabaseAuthAdapter`
//! + real `SupabaseSyncAdapter` + `SyncRunner` against a mock PostgREST `HttpTransport`.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use kaizen_adapter_sqlite::SqliteStorage;
use kaizen_adapter_supabase::{
    HttpMethod, HttpRequest, HttpResponse, HttpTransport, InMemorySessionStore,
    SupabaseAuthAdapter, SupabaseConfig, SupabaseSyncAdapter,
};
use kaizen_app::AppError;
use kaizen_app::memory::{FakeClock, RecordingEventSink, SequentialIdGenerator, block_on_ready};
use kaizen_app::ports::StoragePort;
use kaizen_app::sync::{SyncPolicy, SyncRunner};
use kaizen_app::use_cases::account::{Credentials, sign_in_and_sync};
use kaizen_app::use_cases::goals::{GoalInput, create_goal, list_goal_areas, list_goals};
use kaizen_domain::GoalTargetUnit;
use serde_json::{Value, json};

#[derive(Clone, Default)]
struct FakePostgrestServer {
    state: Arc<Mutex<ServerState>>,
}

#[derive(Default)]
struct ServerState {
    next_seq: i64,
    tables: BTreeMap<String, BTreeMap<String, Value>>,
}

impl HttpTransport for FakePostgrestServer {
    async fn send(&self, req: HttpRequest) -> Result<HttpResponse, AppError> {
        if req.url.contains("/auth/v1/token?grant_type=password") {
            let body = json!({
                "access_token": "jwt-full-stack",
                "refresh_token": "ref-full-stack",
                "expires_in": 3600,
                "user": { "id": "user-123", "email": "owner@kaizen.app" }
            })
            .to_string();
            return Ok(HttpResponse { status: 200, body });
        }

        let path_part = req
            .url
            .split("/rest/v1/")
            .nth(1)
            .unwrap_or("")
            .split('?')
            .next()
            .unwrap_or("")
            .to_owned();

        let mut st = self.state.lock().unwrap();
        match req.method {
            HttpMethod::Post => {
                let rows: Vec<Value> =
                    serde_json::from_str(req.body.as_deref().unwrap_or("[]")).unwrap();
                for mut row in rows {
                    st.next_seq += 1;
                    let seq = st.next_seq;
                    let obj = row.as_object_mut().unwrap();
                    obj.insert("sync_seq".to_owned(), Value::from(seq));
                    let id = obj.get("id").and_then(Value::as_str).unwrap().to_owned();
                    st.tables
                        .entry(path_part.clone())
                        .or_default()
                        .insert(id, row);
                }
                Ok(HttpResponse {
                    status: 201,
                    body: String::new(),
                })
            }
            HttpMethod::Get => {
                let since: i64 = req
                    .url
                    .split("sync_seq=gt.")
                    .nth(1)
                    .and_then(|s| s.split('&').next())
                    .and_then(|s| s.parse().ok())
                    .unwrap_or(0);
                let mut rows: Vec<Value> = st
                    .tables
                    .get(&path_part)
                    .map(|m| {
                        m.values()
                            .filter(|v| {
                                v.get("sync_seq").and_then(Value::as_i64).unwrap_or(0) > since
                            })
                            .cloned()
                            .collect()
                    })
                    .unwrap_or_default();
                rows.sort_by_key(|v| v.get("sync_seq").and_then(Value::as_i64).unwrap_or(0));
                Ok(HttpResponse {
                    status: 200,
                    body: serde_json::to_string(&rows).unwrap(),
                })
            }
        }
    }
}

#[test]
fn sqlite_and_supabase_adapters_sync_round_trip_cleanly() {
    let server = FakePostgrestServer::default();
    let cfg = SupabaseConfig::new("https://mock.supabase.co", "pub-key").unwrap();
    let clock = FakeClock::new(1_798_675_200_000);
    let events = RecordingEventSink::new();

    // Device 1: real SQLite + real SupabaseAuthAdapter + real SupabaseSyncAdapter.
    let db1 = SqliteStorage::open_in_memory().unwrap();
    let auth1 = Arc::new(SupabaseAuthAdapter::new(
        cfg.clone(),
        server.clone(),
        InMemorySessionStore::new(),
    ));
    let remote1 = SupabaseSyncAdapter::new(
        cfg.clone(),
        server.clone(),
        Arc::clone(&auth1),
        clock.clone(),
    );
    let ids1 = SequentialIdGenerator::new("d1");

    let login1 = block_on_ready(sign_in_and_sync(
        &db1,
        &remote1,
        auth1.as_ref(),
        &clock,
        &ids1,
        &events,
        Credentials {
            email: "owner@kaizen.app",
            password: "secret",
        },
    ))
    .unwrap();
    assert!(login1.sync_error.is_none());
    assert_eq!(block_on_ready(db1.count_pending_changes()).unwrap(), 0);

    let areas = block_on_ready(list_goal_areas(&db1)).unwrap();
    let goal = block_on_ready(create_goal(
        &db1,
        &clock,
        &ids1,
        &GoalInput {
            title: "Full Stack Goal",
            area_id: &areas[0].meta.id,
            target_unit: GoalTargetUnit::Minutes,
            weekly_target: 180,
            target_date: Some("2027-01-15"),
        },
    ))
    .unwrap();
    let runner1 = SyncRunner::new(
        SyncPolicy::default(),
        db1.clone(),
        remote1,
        clock.clone(),
        events.clone(),
    );
    assert!(
        block_on_ready(runner1.run_sync_cycle("user-123"))
            .error
            .is_none()
    );
    assert_eq!(block_on_ready(db1.count_pending_changes()).unwrap(), 0);

    // Device 2: fresh SQLite signs in and pulls exact rows via PostgREST codec.
    let db2 = SqliteStorage::open_in_memory().unwrap();
    let auth2 = Arc::new(SupabaseAuthAdapter::new(
        cfg.clone(),
        server.clone(),
        InMemorySessionStore::new(),
    ));
    let remote2 = SupabaseSyncAdapter::new(cfg, server, Arc::clone(&auth2), clock.clone());
    let ids2 = SequentialIdGenerator::new("d2");

    let login2 = block_on_ready(sign_in_and_sync(
        &db2,
        &remote2,
        auth2.as_ref(),
        &clock,
        &ids2,
        &events,
        Credentials {
            email: "owner@kaizen.app",
            password: "secret",
        },
    ))
    .unwrap();
    assert!(login2.sync_error.is_none());
    let goals2 = block_on_ready(list_goals(&db2)).unwrap();
    assert_eq!(goals2.len(), 4);
    assert!(
        goals2
            .iter()
            .any(|g| g.meta.id == goal.meta.id && g.title == "Full Stack Goal")
    );
    assert_eq!(block_on_ready(db2.count_pending_changes()).unwrap(), 0);
}
