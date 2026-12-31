//! End-to-end native controller test with real SQLite + mock PostgREST `HttpTransport`.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use kaizen_adapter_sqlite::SqliteStorage;
use kaizen_adapter_supabase::{
    HttpMethod, HttpRequest, HttpResponse, HttpTransport, InMemorySessionStore,
    SupabaseAuthAdapter, SupabaseConfig, SupabaseSyncAdapter,
};
use kaizen_app::AppError;
use kaizen_app::memory::{FakeClock, RecordingEventSink, SequentialIdGenerator, block_on_ready};
use kaizen_app::sync::SyncPolicy;
use kaizen_ffi::controller::NativeAppController;
use kaizen_ffi::dto::{GoalReq, SaveReviewReq, SyncDirectiveKind};
use serde_json::{Value, json};

#[derive(Clone, Default)]
struct FakePostgrest {
    state: Arc<Mutex<ServerState>>,
}

#[derive(Default)]
struct ServerState {
    next_seq: i64,
    tables: BTreeMap<String, BTreeMap<String, Value>>,
}

impl HttpTransport for FakePostgrest {
    async fn send(&self, req: HttpRequest) -> Result<HttpResponse, AppError> {
        if req.url.contains("/auth/v1/token?grant_type=password") {
            let body = json!({
                "access_token": "jwt-ffi",
                "refresh_token": "ref-ffi",
                "expires_in": 3600,
                "user": { "id": "user-ffi", "email": "owner@kaizen.app" }
            })
            .to_string();
            return Ok(HttpResponse { status: 200, body });
        }
        if req.url.contains("/auth/v1/logout") {
            return Ok(HttpResponse {
                status: 204,
                body: String::new(),
            });
        }

        let table = req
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
                    st.tables.entry(table.clone()).or_default().insert(id, row);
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
                    .get(&table)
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

type TestController = NativeAppController<
    SqliteStorage,
    SupabaseSyncAdapter<FakePostgrest, InMemorySessionStore, FakeClock>,
    SupabaseAuthAdapter<FakePostgrest, InMemorySessionStore>,
    FakeClock,
    SequentialIdGenerator,
    RecordingEventSink,
>;

fn make_controller(server: FakePostgrest, clock: FakeClock, prefix: &str) -> TestController {
    let cfg = SupabaseConfig::new("https://mock.supabase.co", "pub-anon-key").unwrap();
    let storage = SqliteStorage::open_in_memory().unwrap();
    let auth = Arc::new(SupabaseAuthAdapter::new(
        cfg.clone(),
        server.clone(),
        InMemorySessionStore::new(),
    ));
    let remote = SupabaseSyncAdapter::new(cfg, server, Arc::clone(&auth), clock.clone());
    let events = RecordingEventSink::new();
    NativeAppController::new(
        storage,
        remote,
        auth,
        clock,
        SequentialIdGenerator::new(prefix),
        events,
        SyncPolicy::default(),
    )
}

#[test]
fn native_controller_covers_views_auto_sync_convergence_and_sign_out() {
    let server = FakePostgrest::default();
    let clock = FakeClock::new(1_798_675_200_000); // 2026-12-31T00:00:00Z
    let dev1 = make_controller(server.clone(), clock.clone(), "d1");

    let sign_in = block_on_ready(dev1.sign_in("owner@kaizen.app", "pw")).unwrap();
    assert!(sign_in.signed_in);
    assert!(sign_in.sync_error.is_none());

    let today = block_on_ready(dev1.get_today_view("2026-12-31", 0)).unwrap();
    assert!(!today.modes.is_empty());

    let goals_v1 = block_on_ready(dev1.get_goals_view("2026-12-31")).unwrap();
    assert!(!goals_v1.areas.is_empty());
    let area_id = goals_v1.areas[0].id.clone();

    let created = block_on_ready(dev1.create_goal(GoalReq {
        title: "Ship Android Core".to_owned(),
        area_id,
        target_unit: "minutes".to_owned(),
        weekly_target: 240,
        target_date: Some("2027-01-15".to_owned()),
    }))
    .unwrap();
    assert_eq!(
        created.sync_directive.kind,
        SyncDirectiveKind::ScheduleTimer
    );

    let review = block_on_ready(dev1.save_kaizen_review(SaveReviewReq {
        week_start_key: "2026-12-28".to_owned(),
        keep_note: "Morning deep work".to_owned(),
        adjust_note: "Shorter meetings".to_owned(),
    }))
    .unwrap();
    assert_eq!(review.sync_directive.kind, SyncDirectiveKind::ScheduleTimer);

    clock.advance(review.sync_directive.delay_ms.unwrap_or(2_000));
    let due = dev1.on_timer_fired();
    assert_eq!(due.kind, SyncDirectiveKind::RunNow);
    let cycle1 = block_on_ready(dev1.run_due_sync()).unwrap();
    assert!(cycle1.executed);
    assert!(cycle1.error.is_none());
    assert!(cycle1.report.unwrap().pushed >= 2);

    // Second device signs in and converges automatically.
    let dev2 = make_controller(server, clock, "d2");
    block_on_ready(dev2.sign_in("owner@kaizen.app", "pw")).unwrap();
    let goals_v2 = block_on_ready(dev2.get_goals_view("2026-12-31")).unwrap();
    assert!(
        goals_v2
            .active_goals
            .iter()
            .any(|g| g.goal.title == "Ship Android Core")
    );
    let kaizen_v2 = block_on_ready(dev2.get_kaizen_view("2026-12-31", 12)).unwrap();
    assert_eq!(
        kaizen_v2.review.as_ref().map(|r| r.keep_note.as_str()),
        Some("Morning deep work")
    );

    // Sign-out clears session and local state.
    block_on_ready(dev2.sign_out()).unwrap();
    let status = block_on_ready(dev2.get_account_status()).unwrap();
    assert!(!status.signed_in);
}
