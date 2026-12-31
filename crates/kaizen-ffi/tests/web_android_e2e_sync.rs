//! Bidirectional end-to-end sync verification between the real Web controller
//! (`kaizen-wasm::WebAppController` + `InMemoryStorage`) and the real Android controller
//! (`kaizen-ffi::NativeAppController` + `SqliteStorage` v5) over a shared mock
//! Supabase PostgREST + GoTrue server with realistic `on_conflict` rules and fault injection.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use kaizen_adapter_sqlite::SqliteStorage;
use kaizen_adapter_supabase::{
    HttpMethod, HttpRequest, HttpResponse, HttpTransport, InMemorySessionStore,
    SupabaseAuthAdapter, SupabaseConfig, SupabaseSyncAdapter,
};
use kaizen_app::AppError;
use kaizen_app::memory::{
    FakeClock, InMemoryStorage, RecordingEventSink, SequentialIdGenerator, block_on_ready,
};
use kaizen_app::sync::SyncPolicy;
use kaizen_ffi::controller::NativeAppController;
use kaizen_ffi::dto::{
    AddModeBlockReq as FfiAddModeBlockReq, BlockTemplateReq as FfiBlockTemplateReq,
    DayModeReq as FfiDayModeReq, SyncDirectiveKind,
};
use kaizen_wasm::controller::WebAppController;
use kaizen_wasm::dto::{
    AddAdHocBlockReq as WebAddAdHocBlockReq, GoalReq as WebGoalReq,
    SaveReviewReq as WebSaveReviewReq, SignInReq as WebSignInReq,
    UpdateBlockStatusReq as WebUpdateBlockStatusReq,
};
use serde_json::{Value, json};

#[derive(Clone, Default)]
struct MockSupabaseServer {
    state: Arc<Mutex<ServerState>>,
}

#[derive(Default)]
struct ServerState {
    next_seq: i64,
    forced_rest_status: Option<u16>,
    /// Keyed by table name -> canonical conflict key -> row JSON.
    tables: BTreeMap<String, BTreeMap<String, Value>>,
}

impl MockSupabaseServer {
    fn set_forced_rest_status(&self, status: Option<u16>) {
        self.state.lock().unwrap().forced_rest_status = status;
    }

    fn conflict_key(table: &str, row: &Value) -> String {
        let s = |field: &str| row.get(field).and_then(Value::as_str).unwrap_or("");
        match table {
            "day_instances" => format!("{}:{}", s("user_id"), s("date_key")),
            "habit_logs" => format!("{}:{}:{}", s("user_id"), s("habit_id"), s("date_key")),
            "kaizen_reviews" => format!("{}:{}", s("user_id"), s("week_start_key")),
            _ => s("id").to_owned(),
        }
    }
}

impl HttpTransport for MockSupabaseServer {
    async fn send(&self, req: HttpRequest) -> Result<HttpResponse, AppError> {
        if req.url.contains("/auth/v1/token?grant_type=password") {
            let body = json!({
                "access_token": "jwt-e2e-1",
                "refresh_token": "ref-e2e-1",
                "expires_in": 3600,
                "user": { "id": "user-e2e", "email": "owner@kaizen.app" }
            })
            .to_string();
            return Ok(HttpResponse { status: 200, body });
        }
        if req.url.contains("/auth/v1/token?grant_type=refresh_token") {
            let body = json!({
                "access_token": "jwt-e2e-2",
                "refresh_token": "ref-e2e-2",
                "expires_in": 3600,
                "user": { "id": "user-e2e", "email": "owner@kaizen.app" }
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

        let path = req
            .url
            .split("/rest/v1/")
            .nth(1)
            .unwrap_or("")
            .split('?')
            .next()
            .unwrap_or("")
            .to_owned();

        let mut st = self.state.lock().unwrap();
        if let Some(status) = st.forced_rest_status {
            return Ok(HttpResponse {
                status,
                body: json!({
                    "code": format!("HTTP_{status}"),
                    "message": format!("simulated outage {status}")
                })
                .to_string(),
            });
        }

        match req.method {
            HttpMethod::Post => {
                let rows: Vec<Value> =
                    serde_json::from_str(req.body.as_deref().unwrap_or("[]")).unwrap();
                for mut row in rows {
                    st.next_seq += 1;
                    let seq = st.next_seq;
                    let key = Self::conflict_key(&path, &row);
                    row.as_object_mut()
                        .unwrap()
                        .insert("sync_seq".to_owned(), Value::from(seq));
                    st.tables.entry(path.clone()).or_default().insert(key, row);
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
                    .get(&path)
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

type WebClient = WebAppController<
    InMemoryStorage,
    SupabaseSyncAdapter<MockSupabaseServer, InMemorySessionStore, FakeClock>,
    SupabaseAuthAdapter<MockSupabaseServer, InMemorySessionStore>,
    FakeClock,
    SequentialIdGenerator,
    RecordingEventSink,
>;

type AndroidClient = NativeAppController<
    SqliteStorage,
    SupabaseSyncAdapter<MockSupabaseServer, InMemorySessionStore, FakeClock>,
    SupabaseAuthAdapter<MockSupabaseServer, InMemorySessionStore>,
    FakeClock,
    SequentialIdGenerator,
    RecordingEventSink,
>;

fn make_web(server: MockSupabaseServer, clock: FakeClock) -> WebClient {
    let cfg = SupabaseConfig::new("https://e2e.supabase.co", "pub-anon-key").unwrap();
    let storage = InMemoryStorage::new();
    let auth = Arc::new(SupabaseAuthAdapter::new(
        cfg.clone(),
        server.clone(),
        InMemorySessionStore::new(),
    ));
    let remote = SupabaseSyncAdapter::new(cfg, server, Arc::clone(&auth), clock.clone());
    WebAppController::new(
        storage,
        remote,
        auth,
        clock,
        SequentialIdGenerator::new("web"),
        RecordingEventSink::new(),
        SyncPolicy::default(),
    )
}

fn make_android(server: MockSupabaseServer, clock: FakeClock) -> AndroidClient {
    let cfg = SupabaseConfig::new("https://e2e.supabase.co", "pub-anon-key").unwrap();
    let storage = SqliteStorage::open_in_memory().unwrap();
    let auth = Arc::new(SupabaseAuthAdapter::new(
        cfg.clone(),
        server.clone(),
        InMemorySessionStore::new(),
    ));
    let remote = SupabaseSyncAdapter::new(cfg, server, Arc::clone(&auth), clock.clone());
    NativeAppController::new(
        storage,
        remote,
        auth,
        clock,
        SequentialIdGenerator::new("and"),
        RecordingEventSink::new(),
        SyncPolicy::default(),
    )
}

#[test]
fn web_and_android_converge_bidirectionally_with_retries_and_tombstones() {
    let server = MockSupabaseServer::default();
    let clock = FakeClock::new(1_798_675_200_000); // 2026-12-31T00:00:00Z
    let web = make_web(server.clone(), clock.clone());
    let android = make_android(server.clone(), clock.clone());

    // 1. Initial sign-in & deduplicated seed convergence.
    let w_login = block_on_ready(web.sign_in(WebSignInReq {
        email: "owner@kaizen.app".to_owned(),
        password: "secret".to_owned(),
    }))
    .unwrap();
    assert!(w_login.signed_in && w_login.sync_error.is_none());

    let a_login = block_on_ready(android.sign_in("owner@kaizen.app", "secret")).unwrap();
    assert!(a_login.signed_in && a_login.sync_error.is_none());

    let w_modes0 = block_on_ready(web.get_modes_view()).unwrap();
    let a_modes0 = block_on_ready(android.get_modes_view()).unwrap();
    assert_eq!(w_modes0.areas.len(), a_modes0.areas.len());
    assert_eq!(w_modes0.modes.len(), a_modes0.modes.len());
    assert_eq!(w_modes0.templates.len(), a_modes0.templates.len());
    assert_eq!(w_modes0.habits.len(), a_modes0.habits.len());

    // 2. Web mutations -> auto-sync timer -> Android foreground pull.
    let new_area = block_on_ready(web.create_goal_area("Research")).unwrap();
    assert_eq!(new_area.sync_directive.kind, "schedule_timer");

    let g1 = block_on_ready(web.create_goal(WebGoalReq {
        title: "Rust Core Mastery".to_owned(),
        area_id: new_area.data.clone(),
        target_unit: "minutes".to_owned(),
        weekly_target: 300,
        target_date: Some("2027-02-01".to_owned()),
    }))
    .unwrap();
    let g2 = block_on_ready(web.create_goal(WebGoalReq {
        title: "Temporary Goal".to_owned(),
        area_id: new_area.data.clone(),
        target_unit: "sessions".to_owned(),
        weekly_target: 3,
        target_date: None,
    }))
    .unwrap();
    block_on_ready(web.reorder_goals(&g2.data, &g1.data)).unwrap();

    // Ensure today schedule exists on web before adding a free evening block.
    let _ = block_on_ready(web.get_today_view("2026-12-31", 0)).unwrap();
    let block = block_on_ready(web.add_ad_hoc_block(WebAddAdHocBlockReq {
        date_key: "2026-12-31".to_owned(),
        title: "E2E Architecture Reading".to_owned(),
        category: "study".to_owned(),
        color: "steel".to_owned(),
        start_minute: 1260,
        end_minute: 1320,
        goal_id: Some(g1.data.clone()),
        is_overtime: false,
    }))
    .unwrap();
    block_on_ready(web.update_block_status(WebUpdateBlockStatusReq {
        block_id: block.data.clone(),
        status: "done".to_owned(),
        actual_minutes: Some(60),
        friction_tag: Some("low_energy".to_owned()),
        friction_note: "Late evening session".to_owned(),
        goal_id: Some(Some(g1.data.clone())),
    }))
    .unwrap();

    let habit_id = a_modes0.habits[0].id.clone();
    block_on_ready(web.toggle_habit_log(&habit_id, "2026-12-31", true)).unwrap();
    block_on_ready(web.save_kaizen_review(WebSaveReviewReq {
        week_start_key: "2026-12-28".to_owned(),
        keep_note: "Single Rust core".to_owned(),
        adjust_note: "Earlier shutdown".to_owned(),
    }))
    .unwrap();

    clock.advance(2_000);
    assert_eq!(web.on_timer_fired().kind, "run_now");
    let w_sync = block_on_ready(web.run_due_sync()).unwrap();
    assert!(w_sync.executed && w_sync.error.is_none());

    assert_eq!(android.on_foreground().kind, SyncDirectiveKind::RunNow);
    let a_pull = block_on_ready(android.run_due_sync()).unwrap();
    assert!(a_pull.executed && a_pull.error.is_none());
    assert!(a_pull.report.unwrap().pulled > 0);

    let a_goals = block_on_ready(android.get_goals_view("2026-12-31")).unwrap();
    assert!(a_goals.areas.iter().any(|a| a.name == "Research"));
    let idx_temp = a_goals
        .active_goals
        .iter()
        .position(|g| g.goal.title == "Temporary Goal")
        .expect("Temporary Goal must appear on Android");
    let idx_mastery = a_goals
        .active_goals
        .iter()
        .position(|g| g.goal.title == "Rust Core Mastery")
        .expect("Rust Core Mastery must appear on Android");
    assert!(
        idx_temp < idx_mastery,
        "reordered Temporary Goal must precede Rust Core Mastery on Android"
    );

    let a_today = block_on_ready(android.get_today_view("2026-12-31", 0)).unwrap();
    let synced_block = a_today
        .blocks
        .iter()
        .find(|b| b.title == "E2E Architecture Reading")
        .expect("Web block must appear on Android");
    assert_eq!(synced_block.status, "done");
    assert_eq!(synced_block.friction_tag.as_deref(), Some("low_energy"));
    assert!(
        a_today
            .habits
            .iter()
            .any(|h| h.habit_id == habit_id && h.done_today)
    );

    let a_kaizen = block_on_ready(android.get_kaizen_view("2026-12-31", 4)).unwrap();
    assert_eq!(
        a_kaizen.review.as_ref().map(|r| r.keep_note.as_str()),
        Some("Single Rust core")
    );

    // 3. Android offline mutations + HTTP 503 & 429 retryable backoff -> reconnect -> Web pull.
    server.set_forced_rest_status(Some(503));
    let new_mode = block_on_ready(android.create_day_mode(FfiDayModeReq {
        name: "Sprint Mode".to_owned(),
        shutdown_minute: 1080,
        weekdays: vec![1, 2, 3],
    }))
    .unwrap();
    let new_tpl = block_on_ready(android.create_block_template(FfiBlockTemplateReq {
        title: "Design Review".to_owned(),
        area_id: new_area.data.clone(),
        is_rest: false,
        goal_id: Some(g1.data.clone()),
        color: "sage".to_owned(),
    }))
    .unwrap();
    block_on_ready(android.add_mode_block(FfiAddModeBlockReq {
        mode_id: new_mode.id.clone(),
        template_id: Some(new_tpl.id.clone()),
        title: "Design Review".to_owned(),
        category: "deep_work".to_owned(),
        color: "sage".to_owned(),
        start_minute: 540,
        end_minute: 600,
        goal_id: Some(g1.data.clone()),
    }))
    .unwrap();
    block_on_ready(android.complete_day_shutdown("2026-12-31")).unwrap();

    clock.advance(2_000);
    assert_eq!(android.on_timer_fired().kind, SyncDirectiveKind::RunNow);
    let fail_503 = block_on_ready(android.run_due_sync()).unwrap();
    assert!(fail_503.error.is_some());
    assert_eq!(
        fail_503.next_directive.kind,
        SyncDirectiveKind::ScheduleTimer
    );
    let pending_503 = block_on_ready(android.get_account_status())
        .unwrap()
        .pending_count;
    assert!(pending_503 >= 4);

    // Rate-limit HTTP 429 must also be treated as retryable backoff.
    server.set_forced_rest_status(Some(429));
    clock.advance(fail_503.next_directive.delay_ms.unwrap_or(5_000));
    assert_eq!(android.on_timer_fired().kind, SyncDirectiveKind::RunNow);
    let fail_429 = block_on_ready(android.run_due_sync()).unwrap();
    assert!(fail_429.error.is_some());
    assert_eq!(
        fail_429.next_directive.kind,
        SyncDirectiveKind::ScheduleTimer
    );

    // Restore network -> Android drains outbox automatically -> Web pulls changes.
    server.set_forced_rest_status(None);
    assert_eq!(
        android.on_connectivity_restored().kind,
        SyncDirectiveKind::RunNow
    );
    let drained = block_on_ready(android.run_due_sync()).unwrap();
    assert!(drained.executed && drained.error.is_none());
    assert_eq!(drained.report.unwrap().pending_remaining, 0);

    clock.advance(5_000);
    assert_eq!(web.on_foreground().kind, "run_now");
    let w_pull = block_on_ready(web.run_due_sync()).unwrap();
    assert!(w_pull.executed && w_pull.error.is_none());

    let w_modes = block_on_ready(web.get_modes_view()).unwrap();
    let sprint = w_modes
        .modes
        .iter()
        .find(|m| m.name == "Sprint Mode")
        .expect("Android mode must appear on Web");
    assert_eq!(sprint.blocks.len(), 1);
    assert!(w_modes.templates.iter().any(|t| t.title == "Design Review"));
    let w_today = block_on_ready(web.get_today_view("2026-12-31", 0)).unwrap();
    assert!(w_today.is_shutdown_closed);

    // 4. Tombstone delete & archive convergence (no resurrection).
    block_on_ready(web.delete_goal(&g2.data)).unwrap();
    block_on_ready(android.archive_habit(&habit_id)).unwrap();
    clock.advance(2_000);
    let _ = web.on_timer_fired();
    let _ = android.on_timer_fired();
    block_on_ready(web.run_due_sync()).unwrap();
    block_on_ready(android.run_due_sync()).unwrap();
    clock.advance(5_000);
    assert_eq!(web.on_foreground().kind, "run_now");
    assert_eq!(android.on_foreground().kind, SyncDirectiveKind::RunNow);
    block_on_ready(web.run_due_sync()).unwrap();
    block_on_ready(android.run_due_sync()).unwrap();

    let a_goals_after = block_on_ready(android.get_goals_view("2026-12-31")).unwrap();
    assert!(
        !a_goals_after
            .active_goals
            .iter()
            .any(|g| g.goal.id == g2.data)
    );
    let w_modes_after = block_on_ready(web.get_modes_view()).unwrap();
    assert!(!w_modes_after.habits.iter().any(|h| h.id == habit_id));

    // 5. Sign-out isolation: Android clears local state while Web & cloud remain intact.
    block_on_ready(android.sign_out()).unwrap();
    assert!(
        !block_on_ready(android.get_account_status())
            .unwrap()
            .signed_in
    );
    let w_status = block_on_ready(web.get_account_status()).unwrap();
    assert!(w_status.signed_in);
    let w_goals_final = block_on_ready(web.get_goals_view("2026-12-31")).unwrap();
    assert!(
        w_goals_final
            .active_goals
            .iter()
            .any(|g| g.goal.id == g1.data)
    );
}
