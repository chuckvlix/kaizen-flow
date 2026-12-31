//! End-to-end multi-device simulation tests (Web <-> Android via shared remote).

use kaizen_app::AppError;
use kaizen_app::memory::{
    FakeClock, InMemoryAuth, InMemoryRemoteSync, InMemoryStorage, RecordingEventSink,
    SequentialIdGenerator, block_on_ready,
};
use kaizen_app::ports::ClockPort;
use kaizen_app::sync::{SyncDirective, SyncPolicy, SyncRunner};
use kaizen_app::use_cases::account::{Credentials, sign_in_and_sync, sign_out_and_clear};
use kaizen_app::use_cases::goals::{
    GoalInput, create_goal, create_goal_area, delete_goal, delete_goal_area,
    get_goal_lifetime_efforts, list_goal_areas, list_goals, reorder_goals, update_goal_area,
};
use kaizen_app::use_cases::kaizen::{get_kaizen_review, get_weekly_overview, save_kaizen_review};
use kaizen_app::use_cases::modes::{
    BlockTemplateInput, DayModeInput, add_mode_block, create_block_template, create_day_mode,
    create_habit, delete_block_template, delete_day_mode, list_day_modes, list_habits,
    list_mode_blocks, reorder_habits, update_block_template,
};
use kaizen_app::use_cases::today::{
    MoveBlockInput, RescheduleBlockInput, UpdateBlockStatusInput, complete_day_shutdown,
    get_or_create_day_schedule, move_block_to_date, reschedule_block_time, toggle_habit_log,
    update_block_status,
};
use kaizen_domain::{
    BlockCategory, BlockColor, BlockStatus, DomainError, FrictionTag, GoalTargetUnit,
};

struct Device {
    storage: InMemoryStorage,
    remote: InMemoryRemoteSync,
    auth: InMemoryAuth,
    clock: FakeClock,
    ids: SequentialIdGenerator,
    events: RecordingEventSink,
    runner: SyncRunner<InMemoryStorage, InMemoryRemoteSync, FakeClock, RecordingEventSink>,
}

impl Device {
    fn new(name: &str, remote: InMemoryRemoteSync, clock: FakeClock) -> Self {
        let storage = InMemoryStorage::new();
        let auth = InMemoryAuth::new();
        auth.set_session(Some(InMemoryAuth::stub_session(
            "u1",
            "user@kaizen.app",
            clock.now_ms(),
        )));
        let ids = SequentialIdGenerator::new(name);
        let events = RecordingEventSink::new();
        let runner = SyncRunner::new(
            SyncPolicy::default(),
            storage.clone(),
            remote.clone(),
            clock.clone(),
            events.clone(),
        );
        Self {
            storage,
            remote,
            auth,
            clock,
            ids,
            events,
            runner,
        }
    }
}

#[test]
fn web_and_android_sync_without_duplicate_seeds_and_propagate_all_changes() {
    let remote = InMemoryRemoteSync::new();
    let clock = FakeClock::new(1_798_675_200_000); // 2026-12-31T00:00:00Z
    let web = Device::new("web", remote.clone(), clock.clone());
    let android = Device::new("and", remote, clock.clone());

    // 1. Web signs in -> seeds -> pushes initial dataset to cloud.
    let web_login = block_on_ready(sign_in_and_sync(
        &web.storage,
        &web.remote,
        &web.auth,
        &web.clock,
        &web.ids,
        &web.events,
        Credentials {
            email: "user@kaizen.app",
            password: "secret",
        },
    ))
    .unwrap();
    assert!(web_login.sync_error.is_none());
    assert_eq!(
        block_on_ready(list_goal_areas(&web.storage)).unwrap().len(),
        4
    );
    assert_eq!(
        block_on_ready(list_day_modes(&web.storage)).unwrap().len(),
        2
    );

    // 2. Android signs in -> pulls exact data without duplicating starter seeds.
    let and_login = block_on_ready(sign_in_and_sync(
        &android.storage,
        &android.remote,
        &android.auth,
        &android.clock,
        &android.ids,
        &android.events,
        Credentials {
            email: "user@kaizen.app",
            password: "secret",
        },
    ))
    .unwrap();
    assert!(and_login.sync_error.is_none());
    assert_eq!(
        block_on_ready(list_goal_areas(&android.storage))
            .unwrap()
            .len(),
        4
    );
    assert_eq!(
        block_on_ready(list_goals(&android.storage)).unwrap().len(),
        3
    );

    // 3. Web creates SMART goal, reorders goals/habits, reschedules a block, logs habit, completes shutdown.
    clock.advance(10_000);
    let areas = block_on_ready(list_goal_areas(&web.storage)).unwrap();
    let new_goal = block_on_ready(create_goal(
        &web.storage,
        &web.clock,
        &web.ids,
        &GoalInput {
            title: "Launch v4".to_owned().as_str(),
            area_id: &areas[0].meta.id,
            target_unit: GoalTargetUnit::Minutes,
            weekly_target: 300,
            target_date: Some("2027-01-31"),
        },
    ))
    .unwrap();
    let goals_before = block_on_ready(list_goals(&web.storage)).unwrap();
    assert_eq!(goals_before.len(), 4);
    block_on_ready(reorder_goals(
        &web.storage,
        &web.clock,
        &new_goal.meta.id,
        &goals_before[0].meta.id,
    ))
    .unwrap();

    let habits_before = block_on_ready(list_habits(&web.storage)).unwrap();
    let last_habit_id = habits_before.last().unwrap().meta.id.clone();
    let first_habit_id = habits_before.first().unwrap().meta.id.clone();
    block_on_ready(reorder_habits(
        &web.storage,
        &web.clock,
        &last_habit_id,
        &first_habit_id,
    ))
    .unwrap();
    block_on_ready(toggle_habit_log(
        &web.storage,
        &web.clock,
        &web.ids,
        &last_habit_id,
        "2026-12-31",
        true,
    ))
    .unwrap();

    let schedule = block_on_ready(get_or_create_day_schedule(
        &web.storage,
        &web.clock,
        &web.ids,
        "2026-12-31",
    ))
    .unwrap();
    let first_block_id = schedule.blocks[0].meta.id.clone();
    block_on_ready(reschedule_block_time(
        &web.storage,
        &web.clock,
        &RescheduleBlockInput {
            block_id: &first_block_id,
            start_minute: 540,
            end_minute: 660,
            friction_tag: None,
            friction_note: "",
        },
    ))
    .unwrap();
    block_on_ready(update_block_status(
        &web.storage,
        &web.clock,
        &UpdateBlockStatusInput {
            block_id: &first_block_id,
            status: BlockStatus::Done,
            actual_minutes: Some(90),
            friction_tag: None,
            friction_note: "",
            goal_id: Some(Some(&new_goal.meta.id)),
        },
    ))
    .unwrap();
    block_on_ready(complete_day_shutdown(
        &web.storage,
        &web.clock,
        &web.ids,
        "2026-12-31",
    ))
    .unwrap();

    // Debounce -> Web flushes automatically via SyncRunner.
    assert_eq!(
        block_on_ready(web.runner.notify_local_mutation()).unwrap(),
        SyncDirective::ScheduleTimer { delay_ms: 1_500 }
    );
    clock.advance(1_500);
    assert_eq!(web.runner.notify_timer_fired(), SyncDirective::RunNow);
    let web_cycle = block_on_ready(web.runner.run_sync_cycle("u1"));
    assert!(web_cycle.executed && web_cycle.error.is_none());

    // Android returns to foreground after cooldown and observes identical state.
    clock.advance(6_000);
    assert_eq!(android.runner.notify_foreground(), SyncDirective::RunNow);
    let and_cycle = block_on_ready(android.runner.run_sync_cycle("u1"));
    assert!(and_cycle.executed && and_cycle.error.is_none());

    let and_goals = block_on_ready(list_goals(&android.storage)).unwrap();
    assert_eq!(and_goals[0].meta.id, new_goal.meta.id);
    assert_eq!(and_goals[0].title, "Launch v4");

    let and_habits = block_on_ready(list_habits(&android.storage)).unwrap();
    assert_eq!(and_habits[0].meta.id, last_habit_id);

    let and_sched = block_on_ready(get_or_create_day_schedule(
        &android.storage,
        &android.clock,
        &android.ids,
        "2026-12-31",
    ))
    .unwrap();
    assert!(and_sched.instance.shutdown_completed_at.is_some());
    assert_eq!(and_sched.habit_logs.len(), 1);
    assert!(and_sched.habit_logs[0].completed);

    let efforts = block_on_ready(get_goal_lifetime_efforts(&android.storage)).unwrap();
    assert_eq!(efforts[&new_goal.meta.id].total_minutes, 90);
    assert_eq!(efforts[&new_goal.meta.id].total_sessions, 1);

    let overview = block_on_ready(get_weekly_overview(&android.storage, "2026-12-28")).unwrap();
    assert!(overview.overall_goal_ratio > 0.0);
}

#[test]
fn offline_lww_and_delete_goal_unlinks_and_frees_area_across_devices() {
    let remote = InMemoryRemoteSync::new();
    let clock = FakeClock::new(1_798_675_200_000);
    let web = Device::new("web", remote.clone(), clock.clone());
    let android = Device::new("and", remote, clock.clone());

    block_on_ready(sign_in_and_sync(
        &web.storage,
        &web.remote,
        &web.auth,
        &web.clock,
        &web.ids,
        &web.events,
        Credentials {
            email: "user@kaizen.app",
            password: "secret",
        },
    ))
    .unwrap();
    block_on_ready(sign_in_and_sync(
        &android.storage,
        &android.remote,
        &android.auth,
        &android.clock,
        &android.ids,
        &android.events,
        Credentials {
            email: "user@kaizen.app",
            password: "secret",
        },
    ))
    .unwrap();

    // Create custom area + goal + template + mode_block + day_block on Web and sync.
    let custom_area = block_on_ready(create_goal_area(
        &web.storage,
        &web.clock,
        &web.ids,
        "Music",
    ))
    .unwrap();
    let music_goal = block_on_ready(create_goal(
        &web.storage,
        &web.clock,
        &web.ids,
        &GoalInput {
            title: "Practice Piano",
            area_id: &custom_area.meta.id,
            target_unit: GoalTargetUnit::Sessions,
            weekly_target: 3,
            target_date: None,
        },
    ))
    .unwrap();
    let tpl = block_on_ready(create_block_template(
        &web.storage,
        &web.clock,
        &web.ids,
        &BlockTemplateInput {
            title: "Piano",
            area_id: &custom_area.meta.id,
            is_rest: false,
            goal_id: Some(&music_goal.meta.id),
            color: BlockColor::Sand,
        },
    ))
    .unwrap();
    // Area cannot be deleted while goal/template reference it.
    assert!(matches!(
        block_on_ready(delete_goal_area(
            &web.storage,
            &web.clock,
            &custom_area.meta.id
        )),
        Err(AppError::Domain(DomainError::AreaInUse { .. }))
    ));

    // Delete goal -> unlinks template, frees goal reference. Delete template -> frees area.
    clock.advance(5_000);
    block_on_ready(delete_goal(&web.storage, &web.clock, &music_goal.meta.id)).unwrap();
    block_on_ready(delete_block_template(
        &web.storage,
        &web.clock,
        &tpl.meta.id,
    ))
    .unwrap();
    assert!(
        block_on_ready(web.runner.run_sync_cycle("u1"))
            .error
            .is_none()
    );

    // Android pulls and deletes the now-unused area cleanly.
    assert!(
        block_on_ready(android.runner.run_sync_cycle("u1"))
            .error
            .is_none()
    );
    block_on_ready(delete_goal_area(
        &android.storage,
        &android.clock,
        &custom_area.meta.id,
    ))
    .unwrap();
    assert!(
        block_on_ready(android.runner.run_sync_cycle("u1"))
            .error
            .is_none()
    );

    // Offline conflicting edits on habit title: later timestamp wins cleanly.
    let habit_id = block_on_ready(list_habits(&web.storage)).unwrap()[0]
        .meta
        .id
        .clone();
    clock.advance(1_000);
    block_on_ready(create_habit(
        &web.storage,
        &web.clock,
        &web.ids,
        "Web Habit",
        4,
    ))
    .unwrap();
    let _ = block_on_ready(kaizen_app::use_cases::modes::update_habit(
        &web.storage,
        &web.clock,
        &habit_id,
        "Older Web Edit",
        5,
    ))
    .unwrap();
    clock.advance(5_000);
    let _ = block_on_ready(kaizen_app::use_cases::modes::update_habit(
        &android.storage,
        &android.clock,
        &habit_id,
        "Newer Android Edit",
        6,
    ))
    .unwrap();

    block_on_ready(web.runner.run_sync_cycle("u1"));
    block_on_ready(android.runner.run_sync_cycle("u1"));
    block_on_ready(web.runner.run_sync_cycle("u1"));

    let web_habit = block_on_ready(list_habits(&web.storage))
        .unwrap()
        .into_iter()
        .find(|h| h.meta.id == habit_id)
        .unwrap();
    assert_eq!(web_habit.title, "Newer Android Edit");
    assert_eq!(web_habit.weekly_target_days, 6);
}

#[test]
fn mode_area_template_move_kaizen_and_sign_in_error_invariants() {
    let remote = InMemoryRemoteSync::new();
    let clock = FakeClock::new(1_798_675_200_000);
    let dev = Device::new("dev", remote.clone(), clock.clone());

    // Post-login sync network failure is surfaced explicitly (never swallowed!).
    remote.fail_next_with(AppError::Network("offline".to_owned()));
    let login_outcome = block_on_ready(sign_in_and_sync(
        &dev.storage,
        &dev.remote,
        &dev.auth,
        &dev.clock,
        &dev.ids,
        &dev.events,
        Credentials {
            email: "user@kaizen.app",
            password: "secret",
        },
    ))
    .unwrap();
    assert!(login_outcome.sync_error.is_some());
    assert!(login_outcome.sync_report.is_none());

    // Area rename propagates denormalized goal area & mode_block category.
    let areas = block_on_ready(list_goal_areas(&dev.storage)).unwrap();
    let work_id = areas[0].meta.id.clone();
    let mode_id = block_on_ready(list_day_modes(&dev.storage)).unwrap()[0]
        .meta
        .id
        .clone();
    let tpl = block_on_ready(create_block_template(
        &dev.storage,
        &dev.clock,
        &dev.ids,
        &BlockTemplateInput {
            title: "Coding",
            area_id: &work_id,
            is_rest: false,
            goal_id: None,
            color: BlockColor::Steel,
        },
    ))
    .unwrap();
    let mb = block_on_ready(add_mode_block(
        &dev.storage,
        &dev.clock,
        &dev.ids,
        &kaizen_app::use_cases::modes::AddModeBlockInput {
            mode_id: &mode_id,
            template_id: Some(&tpl.meta.id),
            title: "ignored",
            category: BlockCategory::Custom,
            color: BlockColor::Default,
            start_minute: 1260,
            end_minute: 1320,
            goal_id: Some("must-be-cleared"),
        },
    ))
    .unwrap();
    assert_eq!(mb.goal_id, None);
    assert_eq!(mb.category, BlockCategory::DeepWork);
    assert_eq!(mb.color, BlockColor::Steel);

    block_on_ready(update_goal_area(
        &dev.storage,
        &dev.clock,
        &work_id,
        "Estudio",
    ))
    .unwrap();
    let updated_mb = block_on_ready(list_mode_blocks(&dev.storage, &mode_id))
        .unwrap()
        .into_iter()
        .find(|b| b.meta.id == mb.meta.id)
        .unwrap();
    assert_eq!(updated_mb.category, BlockCategory::Study);

    // Updating template updates mode_block only, not materialized day_block.
    let sched = block_on_ready(get_or_create_day_schedule(
        &dev.storage,
        &dev.clock,
        &dev.ids,
        "2026-12-31",
    ))
    .unwrap();
    let orig_day_block = sched
        .blocks
        .iter()
        .find(|b| b.source_mode_block_id.as_deref() == Some(mb.meta.id.as_str()))
        .unwrap()
        .clone();
    block_on_ready(update_block_template(
        &dev.storage,
        &dev.clock,
        &tpl.meta.id,
        &BlockTemplateInput {
            title: "Renamed Coding",
            area_id: &work_id,
            is_rest: false,
            goal_id: None,
            color: BlockColor::Sage,
        },
    ))
    .unwrap();
    let after_mb = block_on_ready(list_mode_blocks(&dev.storage, &mode_id))
        .unwrap()
        .into_iter()
        .find(|b| b.meta.id == mb.meta.id)
        .unwrap();
    assert_eq!(after_mb.title, "Renamed Coding");
    assert_eq!(after_mb.color, BlockColor::Sage);
    let after_day_block = block_on_ready(get_or_create_day_schedule(
        &dev.storage,
        &dev.clock,
        &dev.ids,
        "2026-12-31",
    ))
    .unwrap()
    .blocks
    .into_iter()
    .find(|b| b.meta.id == orig_day_block.meta.id)
    .unwrap();
    assert_eq!(after_day_block.title, "Coding");

    // Moving a block prevents same-day and third-day re-move, allows friction update to same target.
    assert!(
        block_on_ready(move_block_to_date(
            &dev.storage,
            &dev.clock,
            &dev.ids,
            &MoveBlockInput {
                block_id: &orig_day_block.meta.id,
                target_date_key: "2026-12-31",
                friction_tag: None,
                friction_note: "",
                target_start: None,
                target_end: None,
            },
        ))
        .is_err()
    );
    // Target slot 1260..1320 on 2027-01-01 (Workday) is occupied by materialized "Renamed Coding".
    assert!(matches!(
        block_on_ready(move_block_to_date(
            &dev.storage,
            &dev.clock,
            &dev.ids,
            &MoveBlockInput {
                block_id: &orig_day_block.meta.id,
                target_date_key: "2027-01-01",
                friction_tag: Some(FrictionTag::LowEnergy),
                friction_note: "overlap check",
                target_start: None,
                target_end: None,
            },
        )),
        Err(AppError::Domain(DomainError::BlockOverlap { .. }))
    ));
    let (moved, created) = block_on_ready(move_block_to_date(
        &dev.storage,
        &dev.clock,
        &dev.ids,
        &MoveBlockInput {
            block_id: &orig_day_block.meta.id,
            target_date_key: "2027-01-01",
            friction_tag: Some(FrictionTag::LowEnergy),
            friction_note: "tired",
            target_start: Some(1320),
            target_end: Some(1380),
        },
    ))
    .unwrap();
    assert_eq!(moved.status, BlockStatus::Moved);
    assert!(created.is_some());
    assert!(
        block_on_ready(move_block_to_date(
            &dev.storage,
            &dev.clock,
            &dev.ids,
            &MoveBlockInput {
                block_id: &orig_day_block.meta.id,
                target_date_key: "2027-01-02",
                friction_tag: None,
                friction_note: "",
                target_start: None,
                target_end: None,
            },
        ))
        .is_err()
    );
    let (updated_moved, second_created) = block_on_ready(move_block_to_date(
        &dev.storage,
        &dev.clock,
        &dev.ids,
        &MoveBlockInput {
            block_id: &orig_day_block.meta.id,
            target_date_key: "2027-01-01",
            friction_tag: Some(FrictionTag::Overestimated),
            friction_note: "updated",
            target_start: None,
            target_end: None,
        },
    ))
    .unwrap();
    assert!(second_created.is_none());
    assert_eq!(updated_moved.friction_tag, Some(FrictionTag::Overestimated));

    // Delete default mode promotes remaining mode; deleting last remaining mode fails.
    let modes = block_on_ready(list_day_modes(&dev.storage)).unwrap();
    let default_id = modes.iter().find(|m| m.is_default).unwrap().meta.id.clone();
    block_on_ready(delete_day_mode(&dev.storage, &dev.clock, &default_id)).unwrap();
    let remaining = block_on_ready(list_day_modes(&dev.storage)).unwrap();
    assert_eq!(remaining.len(), 1);
    assert!(remaining[0].is_default);
    assert!(matches!(
        block_on_ready(delete_day_mode(
            &dev.storage,
            &dev.clock,
            &remaining[0].meta.id
        )),
        Err(AppError::Domain(DomainError::LastMode))
    ));

    // Adding a mode clears overlapping weekdays from other modes.
    let added = block_on_ready(create_day_mode(
        &dev.storage,
        &dev.clock,
        &dev.ids,
        &DayModeInput {
            name: "Focus Weekend",
            shutdown_minute: 1020,
            weekdays: vec![0, 6],
        },
    ))
    .unwrap();
    let old_weekend = block_on_ready(list_day_modes(&dev.storage))
        .unwrap()
        .into_iter()
        .find(|m| m.meta.id == remaining[0].meta.id)
        .unwrap();
    assert!(old_weekend.weekdays.is_empty());
    assert_eq!(added.weekdays, vec![0, 6]);

    // Kaizen review rejects blank notes and saves/revives valid note.
    assert!(
        block_on_ready(save_kaizen_review(
            &dev.storage,
            &dev.clock,
            &dev.ids,
            "2026-12-31",
            "   ",
            "",
        ))
        .is_err()
    );
    block_on_ready(save_kaizen_review(
        &dev.storage,
        &dev.clock,
        &dev.ids,
        "2026-12-31",
        "Good momentum",
        "Start earlier",
    ))
    .unwrap();
    let review = block_on_ready(get_kaizen_review(&dev.storage, "2026-12-28"))
        .unwrap()
        .unwrap();
    assert_eq!(review.keep_note, "Good momentum");

    // Sign out clears local DB completely.
    block_on_ready(sign_out_and_clear(&dev.storage, &dev.auth, &dev.clock)).unwrap();
    assert!(
        block_on_ready(list_day_modes(&dev.storage))
            .unwrap()
            .is_empty()
    );
}
