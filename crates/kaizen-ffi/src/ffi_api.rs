//! UniFFI object facade and foreign callback trait adapters for Android.

use std::sync::Arc;

use kaizen_adapter_sqlite::SqliteStorage;
use kaizen_adapter_supabase::transport::native_http::UreqHttpTransport;
use kaizen_adapter_supabase::{
    SessionStore, SupabaseAuthAdapter, SupabaseConfig, SupabaseSyncAdapter,
};
use kaizen_app::AppError;
use kaizen_app::ports::{SyncEvent, SyncEventSink};
use kaizen_app::sync::SyncPolicy;

use crate::controller::NativeAppController;
use crate::dto::{
    AccountStatusFfi, AddAdHocBlockReq, AddModeBlockReq, BlockTemplateReq, CreateOutcomeFfi,
    DayModeReq, GoalReq, GoalsViewFfi, HabitReq, KaizenViewFfi, ModesViewFfi, MoveBlockReq,
    MutationOutcomeFfi, RescheduleBlockReq, SaveReviewReq, SignInResultFfi, SyncCycleFfi,
    SyncDirectiveFfi, SyncEventFfi, TimeRangeFfi, TimeRangeInputFfi, TodayViewFfi,
    UpdateBlockStatusReq, UpdateModeBlockReq,
};
use crate::error::FfiError;
use crate::runtime::{RandomUuidGenerator, SystemClock, block_on_ready_or_err};

/// Foreign session store backed by Android Keystore / Encrypted SharedPreferences.
#[uniffi::export(with_foreign)]
pub trait AndroidSessionStore: Send + Sync {
    fn load(&self) -> Result<Option<String>, FfiError>;
    fn save(&self, raw: String) -> Result<(), FfiError>;
    fn clear(&self) -> Result<(), FfiError>;
}

/// Foreign listener notified when sync state changes.
#[uniffi::export(with_foreign)]
pub trait AndroidSyncEventListener: Send + Sync {
    fn on_sync_event(&self, event: SyncEventFfi);
}

#[derive(Clone)]
struct ForeignSessionStore(Arc<dyn AndroidSessionStore>);

impl SessionStore for ForeignSessionStore {
    fn load(&self) -> Result<Option<String>, AppError> {
        self.0.load().map_err(|e| AppError::Storage(e.to_string()))
    }

    fn save(&self, raw: &str) -> Result<(), AppError> {
        self.0
            .save(raw.to_owned())
            .map_err(|e| AppError::Storage(e.to_string()))
    }

    fn clear(&self) -> Result<(), AppError> {
        self.0.clear().map_err(|e| AppError::Storage(e.to_string()))
    }
}

#[derive(Clone)]
struct ForeignEventSink(Arc<dyn AndroidSyncEventListener>);

impl SyncEventSink for ForeignEventSink {
    fn emit(&self, event: SyncEvent) {
        self.0.on_sync_event(event.into());
    }
}

type ConcreteController = NativeAppController<
    SqliteStorage,
    SupabaseSyncAdapter<UreqHttpTransport, ForeignSessionStore, SystemClock>,
    SupabaseAuthAdapter<UreqHttpTransport, ForeignSessionStore>,
    SystemClock,
    RandomUuidGenerator,
    ForeignEventSink,
>;

/// Returns the synchronized v5 schema version shared by local and remote adapters.
#[uniffi::export]
pub fn core_schema_version() -> u32 {
    crate::android_schema_version()
}

/// Main native core handle owned by the Android host process.
#[derive(uniffi::Object)]
pub struct KaizenCore {
    ctrl: ConcreteController,
}

#[uniffi::export]
impl KaizenCore {
    /// Opens the local SQLite v5 database and wires Supabase auth/sync adapters.
    ///
    /// Returns [`FfiError::Validation`] if `supabase_url` or `supabase_key` is empty/invalid.
    #[uniffi::constructor]
    pub fn new(
        db_path: String,
        supabase_url: String,
        supabase_key: String,
        session_store: Arc<dyn AndroidSessionStore>,
        listener: Arc<dyn AndroidSyncEventListener>,
    ) -> Result<Self, FfiError> {
        let config = SupabaseConfig::new(&supabase_url, &supabase_key).map_err(|e| {
            FfiError::Validation {
                detail: e.to_string(),
            }
        })?;
        let storage = SqliteStorage::open(&db_path)?;
        let http = UreqHttpTransport::new();
        let store = ForeignSessionStore(session_store);
        let auth = Arc::new(SupabaseAuthAdapter::new(
            config.clone(),
            http.clone(),
            store,
        ));
        let remote = SupabaseSyncAdapter::new(config, http, Arc::clone(&auth), SystemClock);
        let events = ForeignEventSink(listener);
        let ctrl = NativeAppController::new(
            storage,
            remote,
            auth,
            SystemClock,
            RandomUuidGenerator,
            events,
            SyncPolicy::default(),
        );
        Ok(Self { ctrl })
    }

    // --- Account & Sync ---

    pub fn get_account_status(&self) -> Result<AccountStatusFfi, FfiError> {
        block_on_ready_or_err(self.ctrl.get_account_status()).map_err(Into::into)
    }

    pub fn sign_in(&self, email: String, password: String) -> Result<SignInResultFfi, FfiError> {
        block_on_ready_or_err(self.ctrl.sign_in(&email, &password)).map_err(Into::into)
    }

    pub fn sign_out(&self) -> Result<(), FfiError> {
        block_on_ready_or_err(self.ctrl.sign_out()).map_err(Into::into)
    }

    pub fn sync_now(&self) -> Result<SyncCycleFfi, FfiError> {
        block_on_ready_or_err(self.ctrl.sync_now()).map_err(Into::into)
    }

    pub fn run_due_sync(&self) -> Result<SyncCycleFfi, FfiError> {
        block_on_ready_or_err(self.ctrl.run_due_sync()).map_err(Into::into)
    }

    pub fn on_foreground(&self) -> SyncDirectiveFfi {
        self.ctrl.on_foreground()
    }

    pub fn on_connectivity_restored(&self) -> SyncDirectiveFfi {
        self.ctrl.on_connectivity_restored()
    }

    pub fn on_timer_fired(&self) -> SyncDirectiveFfi {
        self.ctrl.on_timer_fired()
    }

    // --- Queries ---

    pub fn get_today_view(
        &self,
        date_key: String,
        utc_offset_minutes: i32,
    ) -> Result<TodayViewFfi, FfiError> {
        block_on_ready_or_err(self.ctrl.get_today_view(&date_key, utc_offset_minutes))
            .map_err(Into::into)
    }

    pub fn get_goals_view(&self, date_key: String) -> Result<GoalsViewFfi, FfiError> {
        block_on_ready_or_err(self.ctrl.get_goals_view(&date_key)).map_err(Into::into)
    }

    pub fn get_modes_view(&self) -> Result<ModesViewFfi, FfiError> {
        block_on_ready_or_err(self.ctrl.get_modes_view()).map_err(Into::into)
    }

    pub fn get_kaizen_view(
        &self,
        anchor_date_key: String,
        window_weeks: u32,
    ) -> Result<KaizenViewFfi, FfiError> {
        block_on_ready_or_err(self.ctrl.get_kaizen_view(&anchor_date_key, window_weeks))
            .map_err(Into::into)
    }

    // --- Today Mutations ---

    pub fn switch_day_mode(
        &self,
        date_key: String,
        mode_id: String,
    ) -> Result<MutationOutcomeFfi, FfiError> {
        block_on_ready_or_err(self.ctrl.switch_day_mode(&date_key, &mode_id)).map_err(Into::into)
    }

    pub fn update_block_status(
        &self,
        req: UpdateBlockStatusReq,
    ) -> Result<MutationOutcomeFfi, FfiError> {
        block_on_ready_or_err(self.ctrl.update_block_status(req)).map_err(Into::into)
    }

    pub fn reschedule_block_time(
        &self,
        req: RescheduleBlockReq,
    ) -> Result<MutationOutcomeFfi, FfiError> {
        block_on_ready_or_err(self.ctrl.reschedule_block_time(req)).map_err(Into::into)
    }

    pub fn move_block_to_date(&self, req: MoveBlockReq) -> Result<MutationOutcomeFfi, FfiError> {
        block_on_ready_or_err(self.ctrl.move_block_to_date(req)).map_err(Into::into)
    }

    pub fn add_ad_hoc_block(&self, req: AddAdHocBlockReq) -> Result<CreateOutcomeFfi, FfiError> {
        block_on_ready_or_err(self.ctrl.add_ad_hoc_block(req)).map_err(Into::into)
    }

    pub fn complete_day_shutdown(&self, date_key: String) -> Result<MutationOutcomeFfi, FfiError> {
        block_on_ready_or_err(self.ctrl.complete_day_shutdown(&date_key)).map_err(Into::into)
    }

    pub fn toggle_habit_log(
        &self,
        habit_id: String,
        date_key: String,
        completed: bool,
    ) -> Result<MutationOutcomeFfi, FfiError> {
        block_on_ready_or_err(self.ctrl.toggle_habit_log(&habit_id, &date_key, completed))
            .map_err(Into::into)
    }

    // --- Goals & Areas Mutations ---

    pub fn create_goal_area(&self, name: String) -> Result<CreateOutcomeFfi, FfiError> {
        block_on_ready_or_err(self.ctrl.create_goal_area(&name)).map_err(Into::into)
    }

    pub fn update_goal_area(
        &self,
        area_id: String,
        name: String,
    ) -> Result<MutationOutcomeFfi, FfiError> {
        block_on_ready_or_err(self.ctrl.update_goal_area(&area_id, &name)).map_err(Into::into)
    }

    pub fn delete_goal_area(&self, area_id: String) -> Result<MutationOutcomeFfi, FfiError> {
        block_on_ready_or_err(self.ctrl.delete_goal_area(&area_id)).map_err(Into::into)
    }

    pub fn create_goal(&self, req: GoalReq) -> Result<CreateOutcomeFfi, FfiError> {
        block_on_ready_or_err(self.ctrl.create_goal(req)).map_err(Into::into)
    }

    pub fn update_goal(
        &self,
        goal_id: String,
        req: GoalReq,
    ) -> Result<MutationOutcomeFfi, FfiError> {
        block_on_ready_or_err(self.ctrl.update_goal(&goal_id, req)).map_err(Into::into)
    }

    pub fn set_goal_completed(
        &self,
        goal_id: String,
        completed: bool,
    ) -> Result<MutationOutcomeFfi, FfiError> {
        block_on_ready_or_err(self.ctrl.set_goal_completed(&goal_id, completed)).map_err(Into::into)
    }

    pub fn archive_goal(&self, goal_id: String) -> Result<MutationOutcomeFfi, FfiError> {
        block_on_ready_or_err(self.ctrl.archive_goal(&goal_id)).map_err(Into::into)
    }

    pub fn delete_goal(&self, goal_id: String) -> Result<MutationOutcomeFfi, FfiError> {
        block_on_ready_or_err(self.ctrl.delete_goal(&goal_id)).map_err(Into::into)
    }

    pub fn reorder_goals(
        &self,
        source_goal_id: String,
        target_goal_id: String,
    ) -> Result<MutationOutcomeFfi, FfiError> {
        block_on_ready_or_err(self.ctrl.reorder_goals(&source_goal_id, &target_goal_id))
            .map_err(Into::into)
    }

    // --- Modes, Templates & Habits Mutations ---

    pub fn create_day_mode(&self, req: DayModeReq) -> Result<CreateOutcomeFfi, FfiError> {
        block_on_ready_or_err(self.ctrl.create_day_mode(req)).map_err(Into::into)
    }

    pub fn update_day_mode(
        &self,
        mode_id: String,
        req: DayModeReq,
    ) -> Result<MutationOutcomeFfi, FfiError> {
        block_on_ready_or_err(self.ctrl.update_day_mode(&mode_id, req)).map_err(Into::into)
    }

    pub fn delete_day_mode(&self, mode_id: String) -> Result<MutationOutcomeFfi, FfiError> {
        block_on_ready_or_err(self.ctrl.delete_day_mode(&mode_id)).map_err(Into::into)
    }

    pub fn create_block_template(
        &self,
        req: BlockTemplateReq,
    ) -> Result<CreateOutcomeFfi, FfiError> {
        block_on_ready_or_err(self.ctrl.create_block_template(req)).map_err(Into::into)
    }

    pub fn update_block_template(
        &self,
        template_id: String,
        req: BlockTemplateReq,
    ) -> Result<MutationOutcomeFfi, FfiError> {
        block_on_ready_or_err(self.ctrl.update_block_template(&template_id, req))
            .map_err(Into::into)
    }

    pub fn delete_block_template(
        &self,
        template_id: String,
    ) -> Result<MutationOutcomeFfi, FfiError> {
        block_on_ready_or_err(self.ctrl.delete_block_template(&template_id)).map_err(Into::into)
    }

    pub fn add_mode_block(&self, req: AddModeBlockReq) -> Result<CreateOutcomeFfi, FfiError> {
        block_on_ready_or_err(self.ctrl.add_mode_block(req)).map_err(Into::into)
    }

    pub fn update_mode_block_time(
        &self,
        block_id: String,
        start_minute: i32,
        end_minute: i32,
    ) -> Result<MutationOutcomeFfi, FfiError> {
        block_on_ready_or_err(
            self.ctrl
                .update_mode_block_time(&block_id, start_minute, end_minute),
        )
        .map_err(Into::into)
    }

    pub fn update_mode_block(
        &self,
        req: UpdateModeBlockReq,
    ) -> Result<MutationOutcomeFfi, FfiError> {
        block_on_ready_or_err(self.ctrl.update_mode_block(req)).map_err(Into::into)
    }

    pub fn delete_mode_block(&self, block_id: String) -> Result<MutationOutcomeFfi, FfiError> {
        block_on_ready_or_err(self.ctrl.delete_mode_block(&block_id)).map_err(Into::into)
    }

    pub fn create_habit(&self, req: HabitReq) -> Result<CreateOutcomeFfi, FfiError> {
        block_on_ready_or_err(self.ctrl.create_habit(req)).map_err(Into::into)
    }

    pub fn update_habit(
        &self,
        habit_id: String,
        req: HabitReq,
    ) -> Result<MutationOutcomeFfi, FfiError> {
        block_on_ready_or_err(self.ctrl.update_habit(&habit_id, req)).map_err(Into::into)
    }

    pub fn archive_habit(&self, habit_id: String) -> Result<MutationOutcomeFfi, FfiError> {
        block_on_ready_or_err(self.ctrl.archive_habit(&habit_id)).map_err(Into::into)
    }

    pub fn reorder_habits(
        &self,
        source_habit_id: String,
        target_habit_id: String,
    ) -> Result<MutationOutcomeFfi, FfiError> {
        block_on_ready_or_err(self.ctrl.reorder_habits(&source_habit_id, &target_habit_id))
            .map_err(Into::into)
    }

    // --- Kaizen Mutations ---

    pub fn save_kaizen_review(&self, req: SaveReviewReq) -> Result<MutationOutcomeFfi, FfiError> {
        block_on_ready_or_err(self.ctrl.save_kaizen_review(req)).map_err(Into::into)
    }

    // --- Pure Drag / Resize Math Helpers ---

    pub fn compute_drag_move(
        &self,
        blocks: Vec<TimeRangeInputFfi>,
        block_id: String,
        orig_start: i32,
        orig_end: i32,
        delta_minutes: i32,
    ) -> TimeRangeFfi {
        ConcreteController::compute_drag_move(
            &blocks,
            &block_id,
            orig_start,
            orig_end,
            delta_minutes,
        )
    }

    pub fn compute_resize_start(
        &self,
        blocks: Vec<TimeRangeInputFfi>,
        block_id: String,
        orig_start: i32,
        orig_end: i32,
        delta_minutes: i32,
    ) -> TimeRangeFfi {
        ConcreteController::compute_resize_start(
            &blocks,
            &block_id,
            orig_start,
            orig_end,
            delta_minutes,
        )
    }

    pub fn compute_resize_end(
        &self,
        blocks: Vec<TimeRangeInputFfi>,
        block_id: String,
        orig_start: i32,
        orig_end: i32,
        delta_minutes: i32,
    ) -> TimeRangeFfi {
        ConcreteController::compute_resize_end(
            &blocks,
            &block_id,
            orig_start,
            orig_end,
            delta_minutes,
        )
    }
}
