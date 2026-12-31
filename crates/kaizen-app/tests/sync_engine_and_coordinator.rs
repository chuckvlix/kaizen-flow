//! Tests for the offline-first sync engine and automatic Sans-I/O `SyncCoordinator`.

use std::pin::pin;
use std::task::Poll;

use kaizen_app::AppError;
use kaizen_app::memory::{
    FakeClock, InMemoryRemoteSync, InMemoryStorage, ManualGate, RecordingEventSink, block_on_ready,
    poll_once,
};
use kaizen_app::ports::{
    ClockPort, RemoteSyncPort, RemoteSyncRecord, StorageOp, StoragePort, SyncEvent, SyncRecord,
};
use kaizen_app::sync::{
    META_GUEST_PRISTINE, META_OWNER_USER_ID, META_SEED_CREATED_AT, META_SEED_ROW_IDS,
    PULL_PAGE_SIZE, SyncCoordinator, SyncDirective, SyncPolicy, SyncRunner, SyncStatus,
    UPSERT_BATCH_SIZE, encode_seed_row_ids, pull_table_paginated, push_pending_changes,
    sync_with_cloud,
};
use kaizen_domain::{
    BlockCategory, BlockColor, BlockStatus, BlockTemplate, DayBlock, DayInstance, DayMode, Goal,
    GoalArea, GoalTargetUnit, Habit, ModeBlock, SyncMetadata, SyncState, SyncTable,
    build_starter_seed,
};

fn area(id: &str, user_id: Option<&str>, name: &str, sort: i32, updated_at: i64) -> GoalArea {
    GoalArea {
        meta: SyncMetadata {
            id: id.to_owned(),
            user_id: user_id.map(str::to_owned),
            updated_at,
            deleted_at: None,
            sync_state: SyncState::Pending,
        },
        name: name.to_owned(),
        sort_order: sort,
    }
}

#[test]
fn first_sync_guest_pristine_wipes_local_seed_without_pushing_duplicates() {
    let storage = InMemoryStorage::new();
    let remote = InMemoryRemoteSync::new();

    // Cloud already has user's canonical area.
    let remote_area = area("cloud-area", Some("u1"), "Work", 0, 500);
    remote
        .seed_remote(SyncRecord::GoalArea(remote_area))
        .unwrap();

    // Local guest has pristine starter seed.
    let mut seq = 0u32;
    let mut next_id = || {
        seq += 1;
        format!("guest-{seq}")
    };
    let seed = build_starter_seed(100, &mut next_id, None);
    let mut ops: Vec<StorageOp> = seed
        .goal_areas
        .into_iter()
        .map(|r| StorageOp::UpsertRecord(SyncRecord::GoalArea(r)))
        .collect();
    ops.push(StorageOp::SetSyncMeta {
        key: META_GUEST_PRISTINE.to_owned(),
        value: "1".to_owned(),
    });
    ops.push(StorageOp::SetSyncMeta {
        key: META_SEED_CREATED_AT.to_owned(),
        value: "100".to_owned(),
    });
    ops.push(StorageOp::SetSyncMeta {
        key: META_SEED_ROW_IDS.to_owned(),
        value: encode_seed_row_ids(&seed.seed_ids),
    });
    block_on_ready(storage.apply_batch(ops)).unwrap();

    let report = block_on_ready(sync_with_cloud(&storage, &remote, "u1", 1_000)).unwrap();
    assert_eq!(report.pushed, 0);
    assert_eq!(report.pulled, 1);
    assert_eq!(report.pending_remaining, 0);

    let local_areas = storage.snapshot_table(SyncTable::GoalAreas);
    assert_eq!(local_areas.len(), 1);
    assert_eq!(local_areas[0].id(), "cloud-area");
    assert_eq!(
        block_on_ready(storage.get_sync_meta(META_OWNER_USER_ID))
            .unwrap()
            .as_deref(),
        Some("u1")
    );
}

#[test]
fn first_sync_dirty_guest_prunes_untouched_seed_rows_and_pushes_user_edits() {
    let storage = InMemoryStorage::new();
    let remote = InMemoryRemoteSync::new();

    remote
        .seed_remote(SyncRecord::GoalArea(area(
            "cloud-a1",
            Some("u1"),
            "Work",
            0,
            500,
        )))
        .unwrap();

    let mut seq = 0u32;
    let mut next_id = || {
        seq += 1;
        format!("g-{seq}")
    };
    let seed = build_starter_seed(100, &mut next_id, None);
    let mut ops = Vec::new();
    for a in &seed.goal_areas {
        ops.push(StorageOp::UpsertRecord(SyncRecord::GoalArea(a.clone())));
    }
    for m in &seed.day_modes {
        ops.push(StorageOp::UpsertRecord(SyncRecord::DayMode(m.clone())));
    }
    // User edited one habit before signing in.
    let mut custom_habit = seed.habits[0].clone();
    custom_habit.title = "Custom Hydration".to_owned();
    custom_habit.meta.updated_at = 250;
    ops.push(StorageOp::UpsertRecord(SyncRecord::Habit(custom_habit)));
    ops.push(StorageOp::UpsertRecord(SyncRecord::Habit(
        seed.habits[1].clone(),
    )));
    ops.push(StorageOp::SetSyncMeta {
        key: META_GUEST_PRISTINE.to_owned(),
        value: "0".to_owned(),
    });
    ops.push(StorageOp::SetSyncMeta {
        key: META_SEED_CREATED_AT.to_owned(),
        value: "100".to_owned(),
    });
    ops.push(StorageOp::SetSyncMeta {
        key: META_SEED_ROW_IDS.to_owned(),
        value: encode_seed_row_ids(&seed.seed_ids),
    });
    block_on_ready(storage.apply_batch(ops)).unwrap();

    let report = block_on_ready(sync_with_cloud(&storage, &remote, "u1", 1_000)).unwrap();
    // Only the edited habit should have been pushed; untouched seeds were pruned.
    assert_eq!(report.pushed, 1);
    let remote_habits = remote.snapshot_table(SyncTable::Habits);
    assert_eq!(remote_habits.len(), 1);
    if let SyncRecord::Habit(Habit { title, .. }) = &remote_habits[0].record {
        assert_eq!(title, "Custom Hydration");
    } else {
        panic!("expected habit");
    }
    assert!(remote.snapshot_table(SyncTable::DayModes).is_empty());
}

#[test]
fn pull_pagination_stops_on_short_page_and_rejects_stuck_cursor() {
    let remote = InMemoryRemoteSync::new();
    for i in 0..5 {
        remote
            .seed_remote(SyncRecord::GoalArea(area(
                &format!("a-{i}"),
                Some("u1"),
                &format!("Area {i}"),
                i,
                100 + i64::from(i),
            )))
            .unwrap();
    }
    // 5 < PULL_PAGE_SIZE (1000) -> exactly 1 pull call, no wasted empty trailing request.
    let rows = block_on_ready(pull_table_paginated(&remote, SyncTable::GoalAreas, 0)).unwrap();
    assert_eq!(rows.len(), 5);
    assert_eq!(remote.pull_calls(), 1);

    // Seed enough to force 2 pages.
    for i in 5..(PULL_PAGE_SIZE as i32 + 2) {
        remote
            .seed_remote(SyncRecord::GoalArea(area(
                &format!("a-{i}"),
                Some("u1"),
                &format!("Area {i}"),
                i,
                200 + i64::from(i),
            )))
            .unwrap();
    }
    let before = remote.pull_calls();
    let rows = block_on_ready(pull_table_paginated(&remote, SyncTable::GoalAreas, 0)).unwrap();
    assert_eq!(rows.len(), PULL_PAGE_SIZE + 2);
    assert_eq!(remote.pull_calls() - before, 2);

    // Stuck cursor stub.
    struct StuckRemote;
    impl RemoteSyncPort for StuckRemote {
        async fn upsert(&self, _: SyncTable, _: Vec<RemoteSyncRecord>) -> Result<(), AppError> {
            Ok(())
        }
        async fn pull(
            &self,
            _: SyncTable,
            since: i64,
            _: usize,
        ) -> Result<Vec<RemoteSyncRecord>, AppError> {
            Ok(vec![RemoteSyncRecord {
                sync_seq: since,
                record: SyncRecord::GoalArea(area("stuck", Some("u1"), "Stuck", 0, 1)),
            }])
        }
    }
    let err =
        block_on_ready(pull_table_paginated(&StuckRemote, SyncTable::GoalAreas, 10)).unwrap_err();
    assert!(matches!(err, AppError::Sync(_)));
}

#[test]
fn push_chunks_large_batches_at_upsert_batch_size() {
    let storage = InMemoryStorage::new();
    let remote = InMemoryRemoteSync::new();

    let total = UPSERT_BATCH_SIZE + 55;
    let ops: Vec<StorageOp> = (0..total)
        .map(|i| {
            StorageOp::UpsertRecord(SyncRecord::GoalArea(area(
                &format!("bulk-{i}"),
                Some("u1"),
                &format!("Bulk {i}"),
                i as i32,
                100 + i as i64,
            )))
        })
        .collect();
    block_on_ready(storage.apply_batch(ops)).unwrap();

    let pushed = block_on_ready(push_pending_changes(&storage, &remote, "u1")).unwrap();
    assert_eq!(pushed, total);
    assert_eq!(remote.upsert_calls(), 2);
    assert_eq!(remote.max_upsert_chunk(), UPSERT_BATCH_SIZE);
}

#[test]
fn dedup_merges_all_fields_and_marks_repointed_children_pending() {
    let storage = InMemoryStorage::new();
    let remote = InMemoryRemoteSync::new();

    // Remote has older canonical area and template.
    remote
        .seed_remote(SyncRecord::GoalArea(area(
            "remote-area",
            Some("u1"),
            "Work",
            1,
            100,
        )))
        .unwrap();
    remote
        .seed_remote(SyncRecord::BlockTemplate(BlockTemplate {
            meta: SyncMetadata {
                id: "remote-tpl".to_owned(),
                user_id: Some("u1".to_owned()),
                updated_at: 100,
                deleted_at: None,
                sync_state: SyncState::Synced,
            },
            title: "Focus".to_owned(),
            area_id: "remote-area".to_owned(),
            is_rest: false,
            goal_id: None,
            color: BlockColor::Default,
            sort_order: 1,
        }))
        .unwrap();

    // Local has newer duplicate area (different sort_order & casing) + goal + template (different color) + mode + mode_block.
    let local_area = area("local-area", Some("u1"), "  work ", 9, 500);
    let local_goal = Goal {
        meta: SyncMetadata::new_pending("g1".to_owned(), Some("u1".to_owned()), 200),
        title: "MVP".to_owned(),
        area_id: "local-area".to_owned(),
        area: "work".to_owned(),
        target_unit: GoalTargetUnit::Minutes,
        weekly_target: 180,
        target_date: None,
        completed_at: None,
        sort_order: 0,
        archived: false,
    };
    let local_tpl = BlockTemplate {
        meta: SyncMetadata::new_pending("local-tpl".to_owned(), Some("u1".to_owned()), 600),
        title: " focus ".to_owned(),
        area_id: "local-area".to_owned(),
        is_rest: false,
        goal_id: None,
        color: BlockColor::Obsidian,
        sort_order: 4,
    };
    let mode = DayMode {
        meta: SyncMetadata::new_pending("m1".to_owned(), Some("u1".to_owned()), 100),
        name: "Workday".to_owned(),
        shutdown_minute: 1140,
        weekdays: vec![1, 2, 3, 4, 5],
        is_default: true,
        sort_order: 0,
    };
    let mb = ModeBlock {
        meta: SyncMetadata::new_pending("mb1".to_owned(), Some("u1".to_owned()), 200),
        mode_id: "m1".to_owned(),
        template_id: Some("local-tpl".to_owned()),
        title: "Focus".to_owned(),
        category: BlockCategory::DeepWork,
        color: BlockColor::Default,
        start_minute: 540,
        end_minute: 600,
        goal_id: None,
        sort_order: 0,
    };

    block_on_ready(storage.apply_batch(vec![
        StorageOp::SetSyncMeta {
            key: META_OWNER_USER_ID.to_owned(),
            value: "u1".to_owned(),
        },
        StorageOp::UpsertRecord(SyncRecord::GoalArea(local_area)),
        StorageOp::UpsertRecord(SyncRecord::Goal(local_goal)),
        StorageOp::UpsertRecord(SyncRecord::BlockTemplate(local_tpl)),
        StorageOp::UpsertRecord(SyncRecord::DayMode(mode)),
        StorageOp::UpsertRecord(SyncRecord::ModeBlock(mb)),
    ]))
    .unwrap();

    block_on_ready(sync_with_cloud(&storage, &remote, "u1", 1_000)).unwrap();

    // Canonical area kept newer sort_order=9 and name="  work " -> synced to remote.
    let remote_areas = remote.snapshot_table(SyncTable::GoalAreas);
    assert_eq!(remote_areas.len(), 1);
    if let SyncRecord::GoalArea(a) = &remote_areas[0].record {
        assert_eq!(a.meta.id, "remote-area");
        assert_eq!(a.sort_order, 9);
    } else {
        panic!("expected goal area");
    }

    // Goal repointed to remote-area and synced.
    let remote_goals = remote.snapshot_table(SyncTable::Goals);
    assert_eq!(remote_goals.len(), 1);
    if let SyncRecord::Goal(g) = &remote_goals[0].record {
        assert_eq!(g.area_id, "remote-area");
    } else {
        panic!("expected goal");
    }

    // Template deduped onto remote-tpl preserving Obsidian color and sort_order=4, and mode_block repointed!
    let remote_tpls = remote.snapshot_table(SyncTable::BlockTemplates);
    assert_eq!(remote_tpls.len(), 1);
    if let SyncRecord::BlockTemplate(t) = &remote_tpls[0].record {
        assert_eq!(t.meta.id, "remote-tpl");
        assert_eq!(t.color, BlockColor::Obsidian);
        assert_eq!(t.sort_order, 4);
    } else {
        panic!("expected template");
    }
    let remote_mbs = remote.snapshot_table(SyncTable::ModeBlocks);
    if let SyncRecord::ModeBlock(b) = &remote_mbs[0].record {
        assert_eq!(b.template_id.as_deref(), Some("remote-tpl"));
        assert_eq!(b.color, BlockColor::Obsidian);
    } else {
        panic!("expected mode block");
    }
}

#[test]
fn natural_key_collision_rekeys_newer_local_row_to_canonical_remote_id() {
    let storage = InMemoryStorage::new();
    let remote = InMemoryRemoteSync::new();

    remote
        .seed_remote(SyncRecord::DayInstance(DayInstance {
            meta: SyncMetadata {
                id: "remote-di".to_owned(),
                user_id: Some("u1".to_owned()),
                updated_at: 100,
                deleted_at: None,
                sync_state: SyncState::Synced,
            },
            date_key: "2026-12-31".to_owned(),
            mode_id: None,
            shutdown_minute: 1140,
            shutdown_completed_at: None,
            reflection_note: "old remote".to_owned(),
        }))
        .unwrap();

    block_on_ready(storage.apply_batch(vec![
        StorageOp::SetSyncMeta {
            key: META_OWNER_USER_ID.to_owned(),
            value: "u1".to_owned(),
        },
        StorageOp::UpsertRecord(SyncRecord::DayInstance(DayInstance {
            meta: SyncMetadata::new_pending("local-di".to_owned(), Some("u1".to_owned()), 500),
            date_key: "2026-12-31".to_owned(),
            mode_id: None,
            shutdown_minute: 1080,
            shutdown_completed_at: Some(500),
            reflection_note: "newer local".to_owned(),
        })),
    ]))
    .unwrap();

    block_on_ready(sync_with_cloud(&storage, &remote, "u1", 1_000)).unwrap();

    let local = storage.snapshot_table(SyncTable::DayInstances);
    assert_eq!(local.len(), 1);
    assert_eq!(local[0].id(), "remote-di");
    if let SyncRecord::DayInstance(di) = &local[0] {
        assert_eq!(di.reflection_note, "newer local");
    } else {
        panic!("expected day instance");
    }

    let remote_rows = remote.snapshot_table(SyncTable::DayInstances);
    assert_eq!(remote_rows.len(), 1);
    assert_eq!(remote_rows[0].record.id(), "remote-di");
    if let SyncRecord::DayInstance(di) = &remote_rows[0].record {
        assert_eq!(di.reflection_note, "newer local");
    } else {
        panic!("expected day instance");
    }
}

#[test]
fn offline_create_and_delete_parent_child_succeeds_without_fk_failure() {
    let storage = InMemoryStorage::new();
    let remote = InMemoryRemoteSync::new();

    // Parent goal_area and child goal both created AND soft-deleted offline before ever syncing.
    let mut deleted_area = area("a-off", Some("u1"), "Temp", 0, 200);
    deleted_area.meta.deleted_at = Some(200);

    let mut deleted_goal = Goal {
        meta: SyncMetadata::new_pending("g-off".to_owned(), Some("u1".to_owned()), 210),
        title: "Temp Goal".to_owned(),
        area_id: "a-off".to_owned(),
        area: "Temp".to_owned(),
        target_unit: GoalTargetUnit::Minutes,
        weekly_target: 60,
        target_date: None,
        completed_at: None,
        sort_order: 0,
        archived: false,
    };
    deleted_goal.meta.deleted_at = Some(210);

    // Also test mode + mode_block created & deleted offline.
    let mut deleted_mode = DayMode {
        meta: SyncMetadata::new_pending("m-off".to_owned(), Some("u1".to_owned()), 200),
        name: "Temp Mode".to_owned(),
        shutdown_minute: 1140,
        weekdays: vec![],
        is_default: false,
        sort_order: 0,
    };
    deleted_mode.meta.deleted_at = Some(200);

    let mut deleted_mb = ModeBlock {
        meta: SyncMetadata::new_pending("mb-off".to_owned(), Some("u1".to_owned()), 210),
        mode_id: "m-off".to_owned(),
        template_id: None,
        title: "Temp Block".to_owned(),
        category: BlockCategory::Custom,
        color: BlockColor::Default,
        start_minute: 540,
        end_minute: 600,
        goal_id: None,
        sort_order: 0,
    };
    deleted_mb.meta.deleted_at = Some(210);

    block_on_ready(storage.apply_batch(vec![
        StorageOp::SetSyncMeta {
            key: META_OWNER_USER_ID.to_owned(),
            value: "u1".to_owned(),
        },
        StorageOp::UpsertRecord(SyncRecord::GoalArea(deleted_area)),
        StorageOp::UpsertRecord(SyncRecord::Goal(deleted_goal)),
        StorageOp::UpsertRecord(SyncRecord::DayMode(deleted_mode)),
        StorageOp::UpsertRecord(SyncRecord::ModeBlock(deleted_mb)),
    ]))
    .unwrap();

    let pushed = block_on_ready(push_pending_changes(&storage, &remote, "u1")).unwrap();
    assert_eq!(pushed, 4);
    assert_eq!(block_on_ready(storage.count_pending_changes()).unwrap(), 0);
}

#[test]
fn active_remote_parent_and_child_soft_delete_reverse_order_succeeds() {
    let storage = InMemoryStorage::new();
    let remote = InMemoryRemoteSync::new();

    // Seed active parent + child on remote.
    let active_area = area("a-live", Some("u1"), "Live", 0, 100);
    let active_goal = Goal {
        meta: SyncMetadata::new_pending("g-live".to_owned(), Some("u1".to_owned()), 100),
        title: "Live Goal".to_owned(),
        area_id: "a-live".to_owned(),
        area: "Live".to_owned(),
        target_unit: GoalTargetUnit::Minutes,
        weekly_target: 60,
        target_date: None,
        completed_at: None,
        sort_order: 0,
        archived: false,
    };
    remote
        .seed_remote(SyncRecord::GoalArea(active_area.clone()))
        .unwrap();
    remote
        .seed_remote(SyncRecord::Goal(active_goal.clone()))
        .unwrap();

    // Locally soft-delete both; Pass 2 reverse order deletes goal before area so guard trigger passes.
    let mut del_area = active_area;
    del_area.meta.updated_at = 300;
    del_area.meta.deleted_at = Some(300);
    let mut del_goal = active_goal;
    del_goal.meta.updated_at = 250;
    del_goal.meta.deleted_at = Some(250);

    block_on_ready(storage.apply_batch(vec![
        StorageOp::UpsertRecord(SyncRecord::GoalArea(del_area)),
        StorageOp::UpsertRecord(SyncRecord::Goal(del_goal)),
    ]))
    .unwrap();

    let pushed = block_on_ready(push_pending_changes(&storage, &remote, "u1")).unwrap();
    assert_eq!(pushed, 2);
}

#[test]
fn coordinator_debounce_backoff_reset_and_foreground_cooldown() {
    let policy = SyncPolicy {
        mutation_debounce_ms: 1_500,
        initial_backoff_ms: 2_000,
        max_backoff_ms: 10_000,
        min_foreground_interval_ms: 5_000,
    };
    let mut coord = SyncCoordinator::new(policy);

    assert_eq!(coord.status(), SyncStatus::Idle);
    assert_eq!(
        coord.on_local_mutation(100),
        SyncDirective::ScheduleTimer { delay_ms: 1_500 }
    );
    assert_eq!(
        coord.on_local_mutation(600),
        SyncDirective::ScheduleTimer { delay_ms: 1_500 }
    );
    // Timer from first mutation fires early -> rescheduled to remaining debounce.
    assert_eq!(
        coord.on_timer_fired(1_600),
        SyncDirective::ScheduleTimer { delay_ms: 500 }
    );
    assert_eq!(coord.on_timer_fired(2_100), SyncDirective::RunNow);

    // Backoff doubles and caps at max_backoff_ms.
    assert!(coord.begin_sync());
    assert_eq!(
        coord.finish_sync_failure(2_100, true, false),
        SyncDirective::ScheduleTimer { delay_ms: 2_000 }
    );
    assert_eq!(coord.status(), SyncStatus::Offline);
    assert!(coord.begin_sync());
    assert_eq!(
        coord.finish_sync_failure(4_100, true, false),
        SyncDirective::ScheduleTimer { delay_ms: 4_000 }
    );
    assert!(coord.begin_sync());
    assert_eq!(
        coord.finish_sync_failure(8_100, false, false),
        SyncDirective::ScheduleTimer { delay_ms: 8_000 }
    );
    assert!(coord.begin_sync());
    assert_eq!(
        coord.finish_sync_failure(16_100, false, false),
        SyncDirective::ScheduleTimer { delay_ms: 10_000 }
    );

    // Connectivity restored resets backoff immediately.
    assert_eq!(coord.on_connectivity_restored(), SyncDirective::RunNow);
    assert_eq!(coord.consecutive_failures(), 0);

    // Foreground cooldown suppresses redundant pulls.
    assert!(coord.begin_sync());
    assert_eq!(coord.finish_sync_success(20_000, 0), SyncDirective::None);
    assert_eq!(coord.status(), SyncStatus::Synced);
    assert_eq!(coord.on_foreground(23_000), SyncDirective::None);
    assert_eq!(coord.on_foreground(25_000), SyncDirective::RunNow);
}

#[test]
fn sync_runner_enforces_single_flight_and_schedules_followup_for_in_flight_mutation() {
    let storage = InMemoryStorage::new();
    let remote = InMemoryRemoteSync::new();
    let clock = FakeClock::new(1_000);
    let events = RecordingEventSink::new();
    let gate = ManualGate::closed();
    remote.set_pull_gate(Some(gate.clone()));

    let runner = SyncRunner::new(
        SyncPolicy::default(),
        storage.clone(),
        remote.clone(),
        clock.clone(),
        events.clone(),
    );

    // Start first cycle; it suspends on ManualGate.
    let mut fut1 = pin!(runner.run_sync_cycle("u1"));
    assert_eq!(poll_once(&mut fut1), Poll::Pending);
    assert_eq!(runner.status(), SyncStatus::Syncing);

    // Second concurrent call is rejected cleanly by single-flight guard.
    let concurrent = block_on_ready(runner.run_sync_cycle("u1"));
    assert!(!concurrent.executed);

    // Local mutation arriving while sync is suspended marks dirty_while_in_flight.
    block_on_ready(
        storage.apply_batch(vec![StorageOp::UpsertRecord(SyncRecord::DayBlock(
            DayBlock {
                meta: SyncMetadata::new_pending("b1".to_owned(), Some("u1".to_owned()), 1_200),
                date_key: "2026-12-31".to_owned(),
                source_mode_block_id: None,
                goal_id: None,
                title: "In-flight edit".to_owned(),
                category: BlockCategory::DeepWork,
                color: BlockColor::Obsidian,
                start_minute: 540,
                end_minute: 600,
                status: BlockStatus::Planned,
                actual_minutes: 0,
                moved_to_date: None,
                is_overtime: false,
                friction_tag: None,
                friction_note: String::new(),
            },
        ))]),
    )
    .unwrap();
    let dir = block_on_ready(runner.notify_local_mutation()).unwrap();
    assert_eq!(dir, SyncDirective::None);

    // Open gate and finish first cycle -> coordinator automatically schedules follow-up debounce timer!
    gate.open();
    let res1 = match poll_once(&mut fut1) {
        Poll::Ready(r) => r,
        Poll::Pending => panic!("expected first cycle to complete after opening gate"),
    };
    assert!(res1.executed);
    assert!(res1.error.is_none());
    assert_eq!(
        res1.next_directive,
        SyncDirective::ScheduleTimer { delay_ms: 1_500 }
    );
    assert_eq!(runner.status(), SyncStatus::Pending);

    // Event emission order check.
    let emitted = events.events();
    assert!(matches!(emitted[0], SyncEvent::SyncStarted));
    assert!(matches!(emitted[1], SyncEvent::Dirty { pending_count: 1 }));
    assert!(matches!(emitted[2], SyncEvent::SyncSucceeded { .. }));
    assert!(clock.now_ms() >= 1_000);
}

#[test]
fn dedup_of_synced_duplicate_emits_remote_tombstone_after_repointing_children() {
    let storage = InMemoryStorage::new();
    let remote = InMemoryRemoteSync::new();

    // Both areas already exist remotely (e.g., created independently on two synced devices).
    let canonical = area("area-canon", Some("u1"), "Work", 0, 100);
    let mut synced_dup = area("area-dup", Some("u1"), "work", 2, 300);
    synced_dup.meta.sync_state = SyncState::Synced;

    let mut dup_goal = Goal {
        meta: SyncMetadata {
            id: "g-dup".to_owned(),
            user_id: Some("u1".to_owned()),
            updated_at: 200,
            deleted_at: None,
            sync_state: SyncState::Synced,
        },
        title: "Dup Goal".to_owned(),
        area_id: "area-dup".to_owned(),
        area: "work".to_owned(),
        target_unit: GoalTargetUnit::Minutes,
        weekly_target: 60,
        target_date: None,
        completed_at: None,
        sort_order: 0,
        archived: false,
    };
    let mut canon_goal = dup_goal.clone();
    canon_goal.meta.id = "g-canon".to_owned();
    canon_goal.title = "Canon Goal".to_owned();
    canon_goal.area_id = "area-canon".to_owned();
    canon_goal.area = "Work".to_owned();

    remote.seed_remote(SyncRecord::GoalArea(canonical)).unwrap();
    remote
        .seed_remote(SyncRecord::GoalArea(synced_dup.clone()))
        .unwrap();
    remote
        .seed_remote(SyncRecord::Goal(dup_goal.clone()))
        .unwrap();
    remote
        .seed_remote(SyncRecord::Goal(canon_goal.clone()))
        .unwrap();

    // Local device already synced the duplicate area and both goals.
    dup_goal.meta.sync_state = SyncState::Synced;
    canon_goal.meta.sync_state = SyncState::Synced;
    block_on_ready(storage.apply_batch(vec![
        StorageOp::SetSyncMeta {
            key: META_OWNER_USER_ID.to_owned(),
            value: "u1".to_owned(),
        },
        StorageOp::UpsertRecord(SyncRecord::GoalArea(synced_dup)),
        StorageOp::UpsertRecord(SyncRecord::Goal(dup_goal)),
        StorageOp::UpsertRecord(SyncRecord::Goal(canon_goal)),
    ]))
    .unwrap();

    block_on_ready(sync_with_cloud(&storage, &remote, "u1", 1_000)).unwrap();

    // Duplicate area must be soft-deleted remotely (never orphaned!).
    let remote_areas = remote.snapshot_table(SyncTable::GoalAreas);
    let remote_dup = remote_areas
        .iter()
        .find(|r| r.record.id() == "area-dup")
        .expect("tombstoned duplicate should remain in remote table");
    assert!(remote_dup.record.deleted_at().is_some());

    // Both goals must point to canonical area and carry winning casing "work".
    let remote_goals = remote.snapshot_table(SyncTable::Goals);
    assert_eq!(remote_goals.len(), 2);
    for row in remote_goals {
        if let SyncRecord::Goal(g) = row.record {
            assert_eq!(g.area_id, "area-canon");
            assert_eq!(g.area, "work");
        } else {
            panic!("expected goal");
        }
    }
}

#[test]
fn post_seed_sync_failure_returns_sign_in_outcome_instead_of_err() {
    use kaizen_app::memory::{InMemoryAuth, SequentialIdGenerator};
    use kaizen_app::use_cases::account::{Credentials, sign_in_and_sync};

    let storage = InMemoryStorage::new();
    let remote = InMemoryRemoteSync::new();
    let auth = InMemoryAuth::new();
    let clock = FakeClock::new(1_798_675_200_000);
    let ids = SequentialIdGenerator::new("s");
    let events = RecordingEventSink::new();

    // First sync pulls 10 empty tables cleanly; seeding runs; second sync's first pull fails!
    struct FailAfterTenPulls {
        inner: InMemoryRemoteSync,
        remaining_ok_pulls: std::sync::atomic::AtomicUsize,
    }
    impl RemoteSyncPort for FailAfterTenPulls {
        async fn upsert(
            &self,
            table: SyncTable,
            rows: Vec<RemoteSyncRecord>,
        ) -> Result<(), AppError> {
            self.inner.upsert(table, rows).await
        }
        async fn pull(
            &self,
            table: SyncTable,
            since: i64,
            limit: usize,
        ) -> Result<Vec<RemoteSyncRecord>, AppError> {
            let prev = self.remaining_ok_pulls.try_update(
                std::sync::atomic::Ordering::SeqCst,
                std::sync::atomic::Ordering::SeqCst,
                |v| v.checked_sub(1),
            );
            if prev.is_err() {
                return Err(AppError::Network("dropped after seed".to_owned()));
            }
            self.inner.pull(table, since, limit).await
        }
    }

    let flaky = FailAfterTenPulls {
        inner: remote,
        remaining_ok_pulls: std::sync::atomic::AtomicUsize::new(10),
    };
    let outcome = block_on_ready(sign_in_and_sync(
        &storage,
        &flaky,
        &auth,
        &clock,
        &ids,
        &events,
        Credentials {
            email: "new@kaizen.app",
            password: "secret",
        },
    ))
    .expect("post-seed sync error must be surfaced inside SignInOutcome");
    assert!(outcome.sync_report.is_none());
    assert!(matches!(outcome.sync_error, Some(AppError::Network(_))));
    assert!(
        events
            .events()
            .iter()
            .any(|e| matches!(e, SyncEvent::Offline { .. }))
    );
}
