//! Integration tests for `SqliteStorage` v5 schema, migrations, transactions, and multi-device sync.

use kaizen_adapter_sqlite::{SCHEMA_VERSION, SqliteStorage};
use kaizen_app::memory::{
    FakeClock, InMemoryAuth, InMemoryRemoteSync, RecordingEventSink, SequentialIdGenerator,
    block_on_ready,
};
use kaizen_app::ports::{ClockPort, StorageOp, StoragePort, SyncRecord};
use kaizen_app::sync::{SyncPolicy, SyncRunner};
use kaizen_app::use_cases::account::{Credentials, sign_in_and_sync};
use kaizen_app::use_cases::goals::{GoalInput, create_goal, list_goal_areas, list_goals};
use kaizen_domain::{
    BlockCategory, BlockColor, BlockStatus, BlockTemplate, DayBlock, DayInstance, DayMode,
    FrictionTag, Goal, GoalArea, GoalTargetUnit, Habit, HabitLog, KaizenReview, ModeBlock,
    SyncMetadata, SyncState, SyncTable,
};
use rusqlite::Connection;

fn meta(id: &str, user_id: Option<&str>, updated_at: i64, deleted_at: Option<i64>) -> SyncMetadata {
    SyncMetadata {
        id: id.to_owned(),
        user_id: user_id.map(str::to_owned),
        updated_at,
        deleted_at,
        sync_state: SyncState::Pending,
    }
}

#[test]
fn round_trips_all_ten_tables_and_sync_meta_operations() {
    let store = SqliteStorage::open_in_memory().unwrap();
    assert_eq!(store.user_version().unwrap(), SCHEMA_VERSION);

    let records = vec![
        SyncRecord::GoalArea(GoalArea {
            meta: meta("a1", Some("u1"), 100, None),
            name: "Work".to_owned(),
            sort_order: 0,
        }),
        SyncRecord::DayMode(DayMode {
            meta: meta("m1", Some("u1"), 101, None),
            name: "Workday".to_owned(),
            shutdown_minute: 1140,
            weekdays: vec![1, 2, 3, 4, 5],
            is_default: true,
            sort_order: 0,
        }),
        SyncRecord::Goal(Goal {
            meta: meta("g1", Some("u1"), 102, None),
            title: "Ship v4".to_owned(),
            area_id: "a1".to_owned(),
            area: "Work".to_owned(),
            target_unit: GoalTargetUnit::Minutes,
            weekly_target: 360,
            target_date: Some("2027-01-31".to_owned()),
            completed_at: None,
            sort_order: 0,
            archived: false,
        }),
        SyncRecord::BlockTemplate(BlockTemplate {
            meta: meta("t1", Some("u1"), 103, None),
            title: "Deep Work".to_owned(),
            area_id: "a1".to_owned(),
            is_rest: false,
            goal_id: Some("g1".to_owned()),
            color: BlockColor::Obsidian,
            sort_order: 0,
        }),
        SyncRecord::ModeBlock(ModeBlock {
            meta: meta("mb1", Some("u1"), 104, None),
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
            meta: meta("di1", Some("u1"), 105, None),
            date_key: "2026-12-31".to_owned(),
            mode_id: Some("m1".to_owned()),
            shutdown_minute: 1140,
            shutdown_completed_at: Some(900),
            reflection_note: "Solid focus".to_owned(),
        }),
        SyncRecord::DayBlock(DayBlock {
            meta: meta("db1", Some("u1"), 106, Some(999)),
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
            moved_to_date: Some("2027-01-01".to_owned()),
            is_overtime: true,
            friction_tag: Some(FrictionTag::Interruption),
            friction_note: "urgent call".to_owned(),
        }),
        SyncRecord::Habit(Habit {
            meta: meta("h1", Some("u1"), 107, None),
            title: "Hydrate".to_owned(),
            weekly_target_days: 6,
            sort_order: 0,
            archived: false,
        }),
        SyncRecord::HabitLog(HabitLog {
            meta: meta("hl1", Some("u1"), 108, None),
            habit_id: "h1".to_owned(),
            date_key: "2026-12-31".to_owned(),
            completed: true,
        }),
        SyncRecord::KaizenReview(KaizenReview {
            meta: meta("kr1", Some("u1"), 109, None),
            week_start_key: "2026-12-28".to_owned(),
            keep_note: "Morning blocks".to_owned(),
            adjust_note: "Shorter meetings".to_owned(),
            completed_at: Some(1100),
        }),
    ];

    let ops: Vec<StorageOp> = records
        .iter()
        .cloned()
        .map(StorageOp::UpsertRecord)
        .collect();
    block_on_ready(store.apply_batch(ops)).unwrap();
    assert_eq!(block_on_ready(store.count_pending_changes()).unwrap(), 10);

    for expected in &records {
        let loaded = block_on_ready(store.list_all_records(expected.table())).unwrap();
        assert_eq!(loaded, std::slice::from_ref(expected));
    }

    // deleted_only filtering
    assert_eq!(
        block_on_ready(store.list_pending_records(SyncTable::DayBlocks, Some(true)))
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        block_on_ready(store.list_pending_records(SyncTable::DayBlocks, Some(false)))
            .unwrap()
            .len(),
        0
    );

    // MarkSyncedIfUnchanged only transitions exact matching updated_at.
    block_on_ready(store.apply_batch(vec![
        StorageOp::MarkSyncedIfUnchanged {
            table: SyncTable::GoalAreas,
            id: "a1".to_owned(),
            expected_updated_at: 99,
        },
        StorageOp::MarkSyncedIfUnchanged {
            table: SyncTable::Goals,
            id: "g1".to_owned(),
            expected_updated_at: 102,
        },
        StorageOp::SetSyncMetaMaxInt {
            key: "last_pulled_seq:goals".to_owned(),
            value: 50,
        },
        StorageOp::SetSyncMetaMaxInt {
            key: "last_pulled_seq:goals".to_owned(),
            value: 20,
        },
    ]))
    .unwrap();
    assert_eq!(block_on_ready(store.count_pending_changes()).unwrap(), 9);
    assert_eq!(
        block_on_ready(store.get_sync_meta("last_pulled_seq:goals"))
            .unwrap()
            .as_deref(),
        Some("50")
    );

    // ClearAllTables wipes every entity table while leaving sync_meta controlled by caller ops.
    block_on_ready(store.apply_batch(vec![StorageOp::ClearAllTables])).unwrap();
    assert_eq!(block_on_ready(store.count_pending_changes()).unwrap(), 0);
}

#[test]
fn apply_batch_rolls_back_atomically_on_constraint_violation() {
    let store = SqliteStorage::open_in_memory().unwrap();
    let di1 = SyncRecord::DayInstance(DayInstance {
        meta: meta("di-1", Some("u1"), 100, None),
        date_key: "2026-12-31".to_owned(),
        mode_id: None,
        shutdown_minute: 1140,
        shutdown_completed_at: None,
        reflection_note: String::new(),
    });
    block_on_ready(store.apply_batch(vec![StorageOp::UpsertRecord(di1)])).unwrap();

    // Second op violates UNIQUE(date_key) with a different id -> first op (goal area) must roll back!
    let area = SyncRecord::GoalArea(GoalArea {
        meta: meta("should-rollback", Some("u1"), 101, None),
        name: "Temp".to_owned(),
        sort_order: 0,
    });
    let di_conflict = SyncRecord::DayInstance(DayInstance {
        meta: meta("di-2", Some("u1"), 102, None),
        date_key: "2026-12-31".to_owned(),
        mode_id: None,
        shutdown_minute: 1140,
        shutdown_completed_at: None,
        reflection_note: String::new(),
    });
    let res = block_on_ready(store.apply_batch(vec![
        StorageOp::UpsertRecord(area),
        StorageOp::UpsertRecord(di_conflict),
    ]));
    assert!(res.is_err());
    assert!(
        block_on_ready(store.list_all_records(SyncTable::GoalAreas))
            .unwrap()
            .is_empty()
    );
}

#[test]
fn file_backed_sqlite_persists_across_reopen() {
    let unique = format!(
        "kaizen-sqlite-test-{}-{}.db",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    );
    let path = std::env::temp_dir().join(unique);
    let _ = std::fs::remove_file(&path);

    {
        let store = SqliteStorage::open(&path).unwrap();
        block_on_ready(store.apply_batch(vec![
            StorageOp::UpsertRecord(SyncRecord::GoalArea(GoalArea {
                meta: meta("p1", Some("u1"), 123, None),
                name: "Health".to_owned(),
                sort_order: 0,
            })),
            StorageOp::SetSyncMeta {
                key: "owner_user_id".to_owned(),
                value: "u1".to_owned(),
            },
        ]))
        .unwrap();
    }

    {
        let reopened = SqliteStorage::open(&path).unwrap();
        assert_eq!(reopened.user_version().unwrap(), SCHEMA_VERSION);
        let areas = block_on_ready(reopened.list_all_records(SyncTable::GoalAreas)).unwrap();
        assert_eq!(areas.len(), 1);
        assert_eq!(areas[0].id(), "p1");
        assert_eq!(
            block_on_ready(reopened.get_sync_meta("owner_user_id"))
                .unwrap()
                .as_deref(),
            Some("u1")
        );
    }

    let _ = std::fs::remove_file(&path);
    let _ = std::fs::remove_file(path.with_extension("db-wal"));
    let _ = std::fs::remove_file(path.with_extension("db-shm"));
}

#[test]
fn migrates_legacy_v3_database_to_v5_dropping_milestones_and_backfilling_sort_order() {
    let unique = format!(
        "kaizen-sqlite-v3-mig-{}-{}.db",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    );
    let path = std::env::temp_dir().join(unique);
    let _ = std::fs::remove_file(&path);

    {
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch(
            r#"
            CREATE TABLE day_modes (id TEXT PRIMARY KEY, user_id TEXT NULL, name TEXT NOT NULL, shutdown_minute INTEGER NOT NULL, weekdays_json TEXT NOT NULL, is_default INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, deleted_at INTEGER NULL, sync_state TEXT NOT NULL DEFAULT 'pending');
            CREATE TABLE goal_areas (id TEXT PRIMARY KEY, user_id TEXT NULL, name TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, deleted_at INTEGER NULL, sync_state TEXT NOT NULL DEFAULT 'pending');
            CREATE TABLE goals (id TEXT PRIMARY KEY, user_id TEXT NULL, title TEXT NOT NULL, area_id TEXT NOT NULL, area TEXT NOT NULL, target_unit TEXT NOT NULL, weekly_target INTEGER NOT NULL, has_milestones INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, deleted_at INTEGER NULL, sync_state TEXT NOT NULL DEFAULT 'pending');
            CREATE TABLE goal_milestones (id TEXT PRIMARY KEY, goal_id TEXT NOT NULL, title TEXT NOT NULL);
            CREATE INDEX idx_goal_milestones_goal ON goal_milestones(goal_id);
            CREATE TABLE block_templates (id TEXT PRIMARY KEY, user_id TEXT NULL, title TEXT NOT NULL, area_id TEXT NOT NULL, is_rest INTEGER NOT NULL DEFAULT 0, goal_id TEXT NULL, sort_order INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, deleted_at INTEGER NULL, sync_state TEXT NOT NULL DEFAULT 'pending');
            CREATE TABLE mode_blocks (id TEXT PRIMARY KEY, user_id TEXT NULL, mode_id TEXT NOT NULL, template_id TEXT NULL, title TEXT NOT NULL, category TEXT NOT NULL, start_minute INTEGER NOT NULL, end_minute INTEGER NOT NULL, goal_id TEXT NULL, sort_order INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, deleted_at INTEGER NULL, sync_state TEXT NOT NULL DEFAULT 'pending');
            CREATE TABLE day_blocks (id TEXT PRIMARY KEY, user_id TEXT NULL, date_key TEXT NOT NULL, source_mode_block_id TEXT NULL, goal_id TEXT NULL, title TEXT NOT NULL, category TEXT NOT NULL, start_minute INTEGER NOT NULL, end_minute INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'planned', actual_minutes INTEGER NOT NULL DEFAULT 0, moved_to_date TEXT NULL, is_overtime INTEGER NOT NULL DEFAULT 0, friction_tag TEXT NULL, friction_note TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL, deleted_at INTEGER NULL, sync_state TEXT NOT NULL DEFAULT 'pending');
            CREATE TABLE sync_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            INSERT INTO sync_meta (key, value) VALUES ('cursor:goal_milestones', '12'), ('last_pulled_seq:goal_milestones', '12'), ('owner_user_id', 'u1');
            INSERT INTO goals (id, user_id, title, area_id, area, target_unit, weekly_target, updated_at) VALUES
              ('g-b', 'u1', 'Second', 'a1', 'Work', 'minutes', 120, 200),
              ('g-a', 'u1', 'First', 'a1', 'Work', 'minutes', 60, 100);
            PRAGMA user_version = 3;
            "#,
        )
        .unwrap();
    }

    let store = SqliteStorage::open(&path).unwrap();
    assert_eq!(store.user_version().unwrap(), 5);
    assert!(
        block_on_ready(store.get_sync_meta("cursor:goal_milestones"))
            .unwrap()
            .is_none()
    );
    assert!(
        block_on_ready(store.get_sync_meta("last_pulled_seq:goal_milestones"))
            .unwrap()
            .is_none()
    );
    assert_eq!(
        block_on_ready(store.get_sync_meta("owner_user_id"))
            .unwrap()
            .as_deref(),
        Some("u1")
    );

    let goals = block_on_ready(list_goals(&store)).unwrap();
    assert_eq!(goals.len(), 2);
    assert_eq!(goals[0].meta.id, "g-a");
    assert_eq!(goals[0].sort_order, 0);
    assert_eq!(goals[1].meta.id, "g-b");
    assert_eq!(goals[1].sort_order, 1);

    drop(store);
    let _ = std::fs::remove_file(&path);
    let _ = std::fs::remove_file(path.with_extension("db-wal"));
    let _ = std::fs::remove_file(path.with_extension("db-shm"));
}

#[test]
fn two_sqlite_devices_sync_end_to_end_via_sync_runner() {
    let remote = InMemoryRemoteSync::new();
    let clock = FakeClock::new(1_798_675_200_000);
    let web_db = SqliteStorage::open_in_memory().unwrap();
    let android_db = SqliteStorage::open_in_memory().unwrap();
    let web_auth = InMemoryAuth::new();
    let android_auth = InMemoryAuth::new();
    web_auth.set_session(Some(InMemoryAuth::stub_session(
        "u1",
        "user@kaizen.app",
        clock.now_ms(),
    )));
    android_auth.set_session(Some(InMemoryAuth::stub_session(
        "u1",
        "user@kaizen.app",
        clock.now_ms(),
    )));
    let web_ids = SequentialIdGenerator::new("w");
    let events = RecordingEventSink::new();

    block_on_ready(sign_in_and_sync(
        &web_db,
        &remote,
        &web_auth,
        &clock,
        &web_ids,
        &events,
        Credentials {
            email: "user@kaizen.app",
            password: "secret",
        },
    ))
    .unwrap();
    let areas = block_on_ready(list_goal_areas(&web_db)).unwrap();
    let created = block_on_ready(create_goal(
        &web_db,
        &clock,
        &web_ids,
        &GoalInput {
            title: "SQLite Synced Goal",
            area_id: &areas[0].meta.id,
            target_unit: GoalTargetUnit::Minutes,
            weekly_target: 240,
            target_date: Some("2027-02-01"),
        },
    ))
    .unwrap();

    let web_runner = SyncRunner::new(
        SyncPolicy::default(),
        web_db.clone(),
        remote.clone(),
        clock.clone(),
        events.clone(),
    );
    let android_runner = SyncRunner::new(
        SyncPolicy::default(),
        android_db.clone(),
        remote,
        clock,
        events,
    );

    assert!(
        block_on_ready(web_runner.run_sync_cycle("u1"))
            .error
            .is_none()
    );
    assert!(
        block_on_ready(android_runner.run_sync_cycle("u1"))
            .error
            .is_none()
    );

    let android_goals = block_on_ready(list_goals(&android_db)).unwrap();
    assert!(
        android_goals
            .iter()
            .any(|g| g.meta.id == created.meta.id && g.title == "SQLite Synced Goal")
    );
    assert_eq!(block_on_ready(web_db.count_pending_changes()).unwrap(), 0);
    assert_eq!(
        block_on_ready(android_db.count_pending_changes()).unwrap(),
        0
    );
}
