//! Contract tests for Supabase config, PostgREST codec/sync adapter, and GoTrue auth adapter.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use kaizen_adapter_supabase::codec::{postgrest_json_to_remote_record, record_to_postgrest_json};
use kaizen_adapter_supabase::{
    HttpMethod, HttpRequest, HttpResponse, HttpTransport, InMemorySessionStore, SessionStore,
    SupabaseAuthAdapter, SupabaseConfig, SupabaseSyncAdapter,
};
use kaizen_app::AppError;
use kaizen_app::memory::{FakeClock, block_on_ready};
use kaizen_app::ports::{AuthPort, RemoteSyncPort, RemoteSyncRecord, SyncRecord};
use kaizen_domain::{
    BlockCategory, BlockColor, BlockStatus, BlockTemplate, DayBlock, DayInstance, DayMode,
    FrictionTag, Goal, GoalArea, GoalTargetUnit, Habit, HabitLog, KaizenReview, ModeBlock,
    SyncMetadata, SyncState, SyncTable,
};
use serde_json::{Value, json};

#[derive(Clone, Default)]
struct MockTransport {
    requests: Arc<Mutex<Vec<HttpRequest>>>,
    responses: Arc<Mutex<VecDeque<Result<HttpResponse, AppError>>>>,
}

impl MockTransport {
    fn push_ok(&self, status: u16, body: &str) {
        self.responses.lock().unwrap().push_back(Ok(HttpResponse {
            status,
            body: body.to_owned(),
        }));
    }

    fn push_err(&self, err: AppError) {
        self.responses.lock().unwrap().push_back(Err(err));
    }

    fn requests(&self) -> Vec<HttpRequest> {
        self.requests.lock().unwrap().clone()
    }
}

impl HttpTransport for MockTransport {
    async fn send(&self, req: HttpRequest) -> Result<HttpResponse, AppError> {
        self.requests.lock().unwrap().push(req);
        self.responses
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or_else(|| {
                Ok(HttpResponse {
                    status: 200,
                    body: "[]".to_owned(),
                })
            })
    }
}

fn meta(id: &str, updated_at: i64) -> SyncMetadata {
    SyncMetadata {
        id: id.to_owned(),
        user_id: Some("u1".to_owned()),
        updated_at,
        deleted_at: None,
        sync_state: SyncState::Pending,
    }
}

fn session_json(access: &str, refresh: &str, expires_in: i64) -> String {
    json!({
        "access_token": access,
        "refresh_token": refresh,
        "expires_in": expires_in,
        "user": { "id": "u1", "email": "dev@kaizen.app" }
    })
    .to_string()
}

fn header<'a>(req: &'a HttpRequest, name: &str) -> Option<&'a str> {
    req.headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(name))
        .map(|(_, v)| v.as_str())
}

#[test]
fn config_rejects_empty_or_invalid_url_and_key() {
    assert!(SupabaseConfig::new("", "key").is_err());
    assert!(SupabaseConfig::new("ftp://example.com", "key").is_err());
    assert!(SupabaseConfig::new("https://demo.supabase.co", "   ").is_err());

    let cfg = SupabaseConfig::new(" https://demo.supabase.co/// ", " pub-key ").unwrap();
    assert_eq!(cfg.project_url, "https://demo.supabase.co");
    assert_eq!(cfg.api_key, "pub-key");
}

#[test]
fn codec_round_trips_all_ten_tables_matching_postgres_v5_columns() {
    let cases = vec![
        SyncRecord::GoalArea(GoalArea {
            meta: meta("a1", 100),
            name: "Work".to_owned(),
            sort_order: 0,
        }),
        SyncRecord::DayMode(DayMode {
            meta: meta("m1", 101),
            name: "Workday".to_owned(),
            shutdown_minute: 1140,
            weekdays: vec![1, 2, 3, 4, 5],
            is_default: true,
            sort_order: 0,
        }),
        SyncRecord::Goal(Goal {
            meta: meta("g1", 102),
            title: "MVP".to_owned(),
            area_id: "a1".to_owned(),
            area: "Work".to_owned(),
            target_unit: GoalTargetUnit::Minutes,
            weekly_target: 360,
            target_date: Some("2027-01-31".to_owned()),
            completed_at: None,
            sort_order: 1,
            archived: false,
        }),
        SyncRecord::BlockTemplate(BlockTemplate {
            meta: meta("t1", 103),
            title: "Deep Work".to_owned(),
            area_id: "a1".to_owned(),
            is_rest: false,
            goal_id: Some("g1".to_owned()),
            color: BlockColor::Obsidian,
            sort_order: 0,
        }),
        SyncRecord::ModeBlock(ModeBlock {
            meta: meta("mb1", 104),
            mode_id: "m1".to_owned(),
            template_id: Some("t1".to_owned()),
            title: "Deep Work".to_owned(),
            category: BlockCategory::DeepWork,
            color: BlockColor::Obsidian,
            start_minute: 510,
            end_minute: 630,
            goal_id: None,
            sort_order: 0,
        }),
        SyncRecord::DayInstance(DayInstance {
            meta: meta("di1", 105),
            date_key: "2026-12-31".to_owned(),
            mode_id: Some("m1".to_owned()),
            shutdown_minute: 1140,
            shutdown_completed_at: Some(900),
            reflection_note: "Clean day".to_owned(),
        }),
        SyncRecord::DayBlock(DayBlock {
            meta: meta("db1", 106),
            date_key: "2026-12-31".to_owned(),
            source_mode_block_id: Some("mb1".to_owned()),
            goal_id: Some("g1".to_owned()),
            title: "Deep Work".to_owned(),
            category: BlockCategory::DeepWork,
            color: BlockColor::Slate,
            start_minute: 510,
            end_minute: 630,
            status: BlockStatus::Partial,
            actual_minutes: 45,
            moved_to_date: None,
            is_overtime: true,
            friction_tag: Some(FrictionTag::LowEnergy),
            friction_note: "afternoon dip".to_owned(),
        }),
        SyncRecord::Habit(Habit {
            meta: meta("h1", 107),
            title: "Hydrate".to_owned(),
            weekly_target_days: 6,
            sort_order: 0,
            archived: false,
        }),
        SyncRecord::HabitLog(HabitLog {
            meta: meta("hl1", 108),
            habit_id: "h1".to_owned(),
            date_key: "2026-12-31".to_owned(),
            completed: true,
        }),
        SyncRecord::KaizenReview(KaizenReview {
            meta: meta("kr1", 109),
            week_start_key: "2026-12-28".to_owned(),
            keep_note: "Focus".to_owned(),
            adjust_note: "Rest".to_owned(),
            completed_at: Some(1000),
        }),
    ];

    for (idx, record) in cases.into_iter().enumerate() {
        let mut encoded = record_to_postgrest_json(&record).unwrap();
        let obj = encoded.as_object_mut().unwrap();
        // Verify local-only & dropped columns are never emitted.
        assert!(!obj.contains_key("sync_state"));
        assert!(!obj.contains_key("sync_seq"));
        assert!(!obj.contains_key("has_milestones"));
        if record.table() == SyncTable::DayModes {
            assert!(obj.get("weekdays").unwrap().is_array());
            assert!(!obj.contains_key("weekdays_json"));
        }

        // Simulate server-assigned sync_seq on pull.
        obj.insert("sync_seq".to_owned(), Value::from(idx as i64 + 1));
        let decoded = postgrest_json_to_remote_record(record.table(), &encoded).unwrap();
        assert_eq!(decoded.sync_seq, idx as i64 + 1);
        let mut expected = record;
        expected.set_synced();
        assert_eq!(decoded.record, expected);
    }
}

#[test]
fn auth_refresh_preserves_session_on_network_error_and_clears_on_ended_code() {
    let cfg = SupabaseConfig::new("https://demo.supabase.co", "pub-key").unwrap();
    let transport = MockTransport::default();
    let store = InMemorySessionStore::new();
    let auth = SupabaseAuthAdapter::new(cfg.clone(), transport.clone(), store.clone());

    // Sign in with 3600s expiry at t = 1_000_000 ms (1000 s -> expires at 4600 s).
    transport.push_ok(200, &session_json("tok-1", "ref-1", 3600));
    let s =
        block_on_ready(auth.sign_in_with_password("dev@kaizen.app", "secret", 1_000_000)).unwrap();
    assert_eq!(s.access_token, "tok-1");
    assert_eq!(s.user.id, "u1");

    // Near expiry (within 300s lead window, but token still unexpired): network error must NOT retry
    // and must NOT wipe session.
    transport.push_err(AppError::Network("offline".to_owned()));
    let before_reqs = transport.requests().len();
    let kept = block_on_ready(auth.current_session(4_400_000))
        .unwrap()
        .expect("cached unexpired session should remain usable offline");
    assert_eq!(kept.access_token, "tok-1");
    assert_eq!(transport.requests().len() - before_reqs, 1);
    assert!(store.load().unwrap().is_some());

    // Ended refresh code wipes session and returns Ok(None).
    transport.push_ok(
        400,
        r#"{"error_code":"refresh_token_already_used","msg":"Token already used"}"#,
    );
    assert!(
        block_on_ready(auth.current_session(4_400_000))
            .unwrap()
            .is_none()
    );
    assert!(store.load().unwrap().is_none());

    // Project-scoped isolation: session saved for another URL is ignored.
    let other_cfg = SupabaseConfig::new("https://other.supabase.co", "pub-key").unwrap();
    let other_auth = SupabaseAuthAdapter::new(other_cfg, transport.clone(), store.clone());
    transport.push_ok(200, &session_json("other-tok", "other-ref", 3600));
    block_on_ready(other_auth.sign_in_with_password("dev@kaizen.app", "secret", 1_000_000))
        .unwrap();
    assert!(
        block_on_ready(auth.current_session(1_000_000))
            .unwrap()
            .is_none()
    );

    // Sign-out clears local store before sending logout request.
    block_on_ready(other_auth.sign_out(1_000_000)).unwrap();
    assert!(store.load().unwrap().is_none());
    assert!(
        transport
            .requests()
            .last()
            .unwrap()
            .url
            .ends_with("/auth/v1/logout?scope=local")
    );
}

#[test]
fn postgrest_adapter_sends_exact_headers_queries_and_maps_errors() {
    let cfg = SupabaseConfig::new("https://demo.supabase.co", "pub-key").unwrap();
    let transport = MockTransport::default();
    let store = InMemorySessionStore::new();
    let clock = FakeClock::new(1_000_000);
    let auth = Arc::new(SupabaseAuthAdapter::new(
        cfg.clone(),
        transport.clone(),
        store,
    ));
    let sync = SupabaseSyncAdapter::new(cfg, transport.clone(), Arc::clone(&auth), clock);

    transport.push_ok(200, &session_json("jwt-123", "ref-123", 3600));
    block_on_ready(auth.sign_in_with_password("dev@kaizen.app", "secret", 1_000_000)).unwrap();

    // Upsert day_instances verifies composite on_conflict and Prefer header.
    transport.push_ok(201, "");
    let di = RemoteSyncRecord {
        sync_seq: 0,
        record: SyncRecord::DayInstance(DayInstance {
            meta: meta("di1", 100),
            date_key: "2026-12-31".to_owned(),
            mode_id: None,
            shutdown_minute: 1140,
            shutdown_completed_at: None,
            reflection_note: String::new(),
        }),
    };
    block_on_ready(sync.upsert(SyncTable::DayInstances, vec![di.clone()])).unwrap();
    let upsert_req = transport.requests().last().unwrap().clone();
    assert_eq!(upsert_req.method, HttpMethod::Post);
    assert_eq!(
        upsert_req.url,
        "https://demo.supabase.co/rest/v1/day_instances?on_conflict=user_id,date_key"
    );
    assert_eq!(
        header(&upsert_req, "Prefer"),
        Some("resolution=merge-duplicates,return=minimal")
    );
    assert_eq!(header(&upsert_req, "Authorization"), Some("Bearer jwt-123"));

    // Pull verifies exact query & ascending sync_seq parsing.
    transport.push_ok(
        200,
        &json!([
            {
                "id": "a1",
                "user_id": "u1",
                "name": "Work",
                "sort_order": 0,
                "updated_at": 100,
                "deleted_at": null,
                "sync_seq": 7
            }
        ])
        .to_string(),
    );
    let pulled = block_on_ready(sync.pull(SyncTable::GoalAreas, 5, 1000)).unwrap();
    assert_eq!(pulled.len(), 1);
    assert_eq!(pulled[0].sync_seq, 7);
    let pull_req = transport.requests().last().unwrap().clone();
    assert_eq!(pull_req.method, HttpMethod::Get);
    assert_eq!(
        pull_req.url,
        "https://demo.supabase.co/rest/v1/goal_areas?select=*&sync_seq=gt.5&order=sync_seq.asc&limit=1000"
    );

    // Out-of-order sync_seq rejected cleanly.
    transport.push_ok(
        200,
        &json!([
            { "id": "a1", "user_id": "u1", "name": "A", "sort_order": 0, "updated_at": 1, "deleted_at": null, "sync_seq": 10 },
            { "id": "a2", "user_id": "u1", "name": "B", "sort_order": 1, "updated_at": 2, "deleted_at": null, "sync_seq": 9 }
        ])
        .to_string(),
    );
    assert!(matches!(
        block_on_ready(sync.pull(SyncTable::GoalAreas, 0, 1000)),
        Err(AppError::Sync(_))
    ));

    // Error mapping: 23503 -> ForeignKeyViolation, 401 -> Auth, 503 -> Network, PGRST204 -> Sync.
    transport.push_ok(409, r#"{"code":"23503","message":"FK violation"}"#);
    assert!(matches!(
        block_on_ready(sync.upsert(SyncTable::DayInstances, vec![di.clone()])),
        Err(AppError::ForeignKeyViolation {
            table: SyncTable::DayInstances,
            ..
        })
    ));

    transport.push_ok(401, r#"{"code":"PGRST301","message":"JWT expired"}"#);
    assert!(matches!(
        block_on_ready(sync.upsert(SyncTable::DayInstances, vec![di.clone()])),
        Err(AppError::Auth { status: 401, .. })
    ));

    transport.push_ok(503, r#"{"message":"unavailable"}"#);
    assert!(matches!(
        block_on_ready(sync.upsert(SyncTable::DayInstances, vec![di.clone()])),
        Err(AppError::Network(_))
    ));

    transport.push_ok(
        400,
        r#"{"code":"PGRST204","message":"column sort_order not found"}"#,
    );
    let schema_err = block_on_ready(sync.upsert(SyncTable::DayInstances, vec![di])).unwrap_err();
    assert!(
        matches!(schema_err, AppError::Sync(msg) if msg.contains("PGRST204") && msg.contains("sort_order"))
    );
}
