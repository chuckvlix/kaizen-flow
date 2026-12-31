//! Native tests for `WebAppController` JSON DTOs, mutations, auto-sync directives, and drag math.

use std::sync::Arc;

use kaizen_app::memory::{
    FakeClock, InMemoryAuth, InMemoryRemoteSync, InMemoryStorage, RecordingEventSink,
    SequentialIdGenerator, block_on_ready,
};
use kaizen_app::sync::SyncPolicy;
use kaizen_wasm::controller::WebAppController;
use kaizen_wasm::dto::{
    AddAdHocBlockReq, DragCalcReq, DragRangeDto, GoalReq, SaveReviewReq, SignInReq,
    UpdateBlockStatusReq,
};

fn make_controller() -> (
    WebAppController<
        InMemoryStorage,
        InMemoryRemoteSync,
        InMemoryAuth,
        FakeClock,
        SequentialIdGenerator,
        RecordingEventSink,
    >,
    FakeClock,
) {
    let clock = FakeClock::new(1_798_675_200_000); // 2026-12-31T00:00:00Z
    let storage = InMemoryStorage::new();
    let remote = InMemoryRemoteSync::new();
    let auth = Arc::new(InMemoryAuth::new());
    let ids = SequentialIdGenerator::new("wasm");
    let events = RecordingEventSink::new();
    let ctrl = WebAppController::new(
        storage,
        remote,
        auth,
        clock.clone(),
        ids,
        events,
        SyncPolicy::default(),
    );
    (ctrl, clock)
}

#[test]
fn controller_full_web_workflow_and_auto_sync_directives() {
    let (ctrl, clock) = make_controller();

    let status0 = block_on_ready(ctrl.get_account_status()).unwrap();
    assert!(!status0.signed_in);

    let login = block_on_ready(ctrl.sign_in(SignInReq {
        email: "web@kaizen.app".to_owned(),
        password: "secret".to_owned(),
    }))
    .unwrap();
    assert!(login.signed_in);
    assert!(login.sync_error.is_none());

    // Today view lazily materializes starter schedule.
    let today = block_on_ready(ctrl.get_today_view("2026-12-31", 0)).unwrap();
    assert!(!today.blocks.is_empty());
    assert_eq!(today.modes.len(), 2);

    // Creating a goal emits schedule_timer directive.
    let goals0 = block_on_ready(ctrl.get_goals_view("2026-12-31")).unwrap();
    assert_eq!(goals0.areas.len(), 4);
    let created = block_on_ready(ctrl.create_goal(GoalReq {
        title: "Preact WASM".to_owned(),
        area_id: goals0.areas[0].id.clone(),
        target_unit: "minutes".to_owned(),
        weekly_target: 180,
        target_date: Some("2027-01-31".to_owned()),
    }))
    .unwrap();
    assert_eq!(created.sync_directive.kind, "schedule_timer");
    assert_eq!(created.sync_directive.delay_ms, Some(1_500));

    // Add ad-hoc block, mark done linked to new goal, save Kaizen review.
    let added = block_on_ready(ctrl.add_ad_hoc_block(AddAdHocBlockReq {
        date_key: "2026-12-31".to_owned(),
        title: "WASM Coding".to_owned(),
        category: "deep_work".to_owned(),
        color: "obsidian".to_owned(),
        start_minute: 1260,
        end_minute: 1320,
        goal_id: Some(created.data.clone()),
        is_overtime: false,
    }))
    .unwrap();
    block_on_ready(ctrl.update_block_status(UpdateBlockStatusReq {
        block_id: added.data,
        status: "done".to_owned(),
        actual_minutes: Some(60),
        friction_tag: None,
        friction_note: String::new(),
        goal_id: Some(Some(created.data.clone())),
    }))
    .unwrap();
    block_on_ready(ctrl.save_kaizen_review(SaveReviewReq {
        week_start_key: "2026-12-28".to_owned(),
        keep_note: "Clean Hexagonal core".to_owned(),
        adjust_note: String::new(),
    }))
    .unwrap();

    // Advance clock past debounce timer -> timer fires run_now -> flushes all pending rows.
    clock.advance(1_500);
    assert_eq!(ctrl.on_timer_fired().kind, "run_now");
    let sync = block_on_ready(ctrl.run_due_sync()).unwrap();
    assert!(sync.executed);
    assert!(sync.error.is_none());
    assert_eq!(sync.status, "synced");

    let kaizen = block_on_ready(ctrl.get_kaizen_view("2026-12-31", 4)).unwrap();
    assert_eq!(kaizen.trend.window_weeks, 4);
    assert!(kaizen.trend.total_productive_minutes >= 60);
    assert_eq!(kaizen.review.unwrap().keep_note, "Clean Hexagonal core");

    let modes = block_on_ready(ctrl.get_modes_view()).unwrap();
    assert_eq!(modes.templates.len(), 7);
    assert_eq!(modes.habits.len(), 3);

    // Pure drag / resize calculation helpers.
    let drag_req = DragCalcReq {
        blocks: vec![
            DragRangeDto {
                id: "a".to_owned(),
                title: "A".to_owned(),
                start_minute: 540,
                end_minute: 600,
            },
            DragRangeDto {
                id: "b".to_owned(),
                title: "B".to_owned(),
                start_minute: 660,
                end_minute: 720,
            },
        ],
        block_id: "a".to_owned(),
        orig_start: 540,
        orig_end: 600,
        delta_minutes: 100,
    };
    let moved = WebAppController::<
        InMemoryStorage,
        InMemoryRemoteSync,
        InMemoryAuth,
        FakeClock,
        SequentialIdGenerator,
        RecordingEventSink,
    >::compute_drag_move(&drag_req);
    assert_eq!((moved.start_minute, moved.end_minute), (600, 660));
}
