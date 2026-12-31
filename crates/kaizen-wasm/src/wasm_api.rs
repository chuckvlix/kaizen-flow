//! `wasm-bindgen` entrypoint exposing `KaizenWebClient` to the Preact frontend.

use std::sync::Arc;

use kaizen_adapter_supabase::{SupabaseAuthAdapter, SupabaseConfig, SupabaseSyncAdapter};
use kaizen_app::AppError;
use kaizen_app::sync::SyncPolicy;
use serde::Serialize;
use serde::de::DeserializeOwned;
use wasm_bindgen::prelude::*;

use crate::browser_http::{
    BrowserClock, BrowserUuidGenerator, CallbackEventSink, FetchHttpTransport,
    LocalStorageSessionStore,
};
use crate::browser_storage::IndexedDbStorage;
use crate::controller::WebAppController;
use crate::dto::{
    AddAdHocBlockReq, AddModeBlockReq, BlockTemplateReq, DayModeReq, DragCalcReq, GoalReq,
    HabitReq, MoveBlockReq, RescheduleBlockReq, SaveReviewReq, SignInReq, UpdateBlockStatusReq,
    UpdateModeBlockReq,
};

type InnerController = WebAppController<
    IndexedDbStorage,
    SupabaseSyncAdapter<FetchHttpTransport, LocalStorageSessionStore, BrowserClock>,
    SupabaseAuthAdapter<FetchHttpTransport, LocalStorageSessionStore>,
    BrowserClock,
    BrowserUuidGenerator,
    CallbackEventSink,
>;

fn to_js_error(err: AppError) -> JsValue {
    JsValue::from_str(&err.to_string())
}

fn to_js_json<T: Serialize>(value: &T) -> Result<JsValue, JsValue> {
    let raw = serde_json::to_string(value).map_err(|e| JsValue::from_str(&e.to_string()))?;
    js_sys::JSON::parse(&raw)
}

fn from_json_str<T: DeserializeOwned>(raw: &str) -> Result<T, JsValue> {
    serde_json::from_str(raw).map_err(|e| JsValue::from_str(&format!("invalid request JSON: {e}")))
}

/// WebAssembly client bound to Preact via `wasm-bindgen`.
#[wasm_bindgen]
pub struct KaizenWebClient {
    inner: InnerController,
}

#[wasm_bindgen]
impl KaizenWebClient {
    /// Initializes IndexedDB persistence and Supabase adapters without silently defaulting URLs.
    pub async fn create(
        supabase_url: String,
        supabase_key: String,
        on_sync_event: Option<js_sys::Function>,
    ) -> Result<KaizenWebClient, JsValue> {
        let config = SupabaseConfig::new(&supabase_url, &supabase_key).map_err(to_js_error)?;
        let storage = IndexedDbStorage::open().await.map_err(to_js_error)?;
        let clock = BrowserClock;
        let ids = BrowserUuidGenerator;
        let events = CallbackEventSink::new(on_sync_event);
        let auth = Arc::new(SupabaseAuthAdapter::new(
            config.clone(),
            FetchHttpTransport,
            LocalStorageSessionStore,
        ));
        let remote =
            SupabaseSyncAdapter::new(config, FetchHttpTransport, Arc::clone(&auth), clock.clone());
        let inner = WebAppController::new(
            storage,
            remote,
            auth,
            clock,
            ids,
            events,
            SyncPolicy::default(),
        );
        Ok(Self { inner })
    }

    pub async fn get_account_status(&self) -> Result<JsValue, JsValue> {
        to_js_json(&self.inner.get_account_status().await.map_err(to_js_error)?)
    }

    pub async fn sign_in(&self, req_json: &str) -> Result<JsValue, JsValue> {
        let req: SignInReq = from_json_str(req_json)?;
        to_js_json(&self.inner.sign_in(req).await.map_err(to_js_error)?)
    }

    pub async fn sign_out(&self) -> Result<(), JsValue> {
        self.inner.sign_out().await.map_err(to_js_error)
    }

    pub async fn sync_now(&self) -> Result<JsValue, JsValue> {
        to_js_json(&self.inner.sync_now().await.map_err(to_js_error)?)
    }

    pub fn on_foreground(&self) -> Result<JsValue, JsValue> {
        to_js_json(&self.inner.on_foreground())
    }

    pub fn on_connectivity_restored(&self) -> Result<JsValue, JsValue> {
        to_js_json(&self.inner.on_connectivity_restored())
    }

    pub fn on_timer_fired(&self) -> Result<JsValue, JsValue> {
        to_js_json(&self.inner.on_timer_fired())
    }

    pub async fn run_due_sync(&self) -> Result<JsValue, JsValue> {
        to_js_json(&self.inner.run_due_sync().await.map_err(to_js_error)?)
    }

    pub async fn get_today_view(
        &self,
        date_key: &str,
        utc_offset_minutes: i32,
    ) -> Result<JsValue, JsValue> {
        to_js_json(
            &self
                .inner
                .get_today_view(date_key, utc_offset_minutes)
                .await
                .map_err(to_js_error)?,
        )
    }

    pub async fn get_goals_view(&self, date_key: &str) -> Result<JsValue, JsValue> {
        to_js_json(
            &self
                .inner
                .get_goals_view(date_key)
                .await
                .map_err(to_js_error)?,
        )
    }

    pub async fn get_modes_view(&self) -> Result<JsValue, JsValue> {
        to_js_json(&self.inner.get_modes_view().await.map_err(to_js_error)?)
    }

    pub async fn get_kaizen_view(
        &self,
        anchor_date_key: &str,
        window_weeks: u32,
    ) -> Result<JsValue, JsValue> {
        to_js_json(
            &self
                .inner
                .get_kaizen_view(anchor_date_key, window_weeks)
                .await
                .map_err(to_js_error)?,
        )
    }

    pub async fn switch_day_mode(&self, date_key: &str, mode_id: &str) -> Result<JsValue, JsValue> {
        to_js_json(
            &self
                .inner
                .switch_day_mode(date_key, mode_id)
                .await
                .map_err(to_js_error)?,
        )
    }

    pub async fn update_block_status(&self, req_json: &str) -> Result<JsValue, JsValue> {
        let req: UpdateBlockStatusReq = from_json_str(req_json)?;
        to_js_json(
            &self
                .inner
                .update_block_status(req)
                .await
                .map_err(to_js_error)?,
        )
    }

    pub async fn reschedule_block_time(&self, req_json: &str) -> Result<JsValue, JsValue> {
        let req: RescheduleBlockReq = from_json_str(req_json)?;
        to_js_json(
            &self
                .inner
                .reschedule_block_time(req)
                .await
                .map_err(to_js_error)?,
        )
    }

    pub async fn move_block_to_date(&self, req_json: &str) -> Result<JsValue, JsValue> {
        let req: MoveBlockReq = from_json_str(req_json)?;
        to_js_json(
            &self
                .inner
                .move_block_to_date(req)
                .await
                .map_err(to_js_error)?,
        )
    }

    pub async fn add_ad_hoc_block(&self, req_json: &str) -> Result<JsValue, JsValue> {
        let req: AddAdHocBlockReq = from_json_str(req_json)?;
        to_js_json(
            &self
                .inner
                .add_ad_hoc_block(req)
                .await
                .map_err(to_js_error)?,
        )
    }

    pub async fn complete_day_shutdown(&self, date_key: &str) -> Result<JsValue, JsValue> {
        to_js_json(
            &self
                .inner
                .complete_day_shutdown(date_key)
                .await
                .map_err(to_js_error)?,
        )
    }

    pub async fn toggle_habit_log(
        &self,
        habit_id: &str,
        date_key: &str,
        completed: bool,
    ) -> Result<JsValue, JsValue> {
        to_js_json(
            &self
                .inner
                .toggle_habit_log(habit_id, date_key, completed)
                .await
                .map_err(to_js_error)?,
        )
    }

    pub async fn create_goal_area(&self, name: &str) -> Result<JsValue, JsValue> {
        to_js_json(
            &self
                .inner
                .create_goal_area(name)
                .await
                .map_err(to_js_error)?,
        )
    }

    pub async fn update_goal_area(&self, area_id: &str, name: &str) -> Result<JsValue, JsValue> {
        to_js_json(
            &self
                .inner
                .update_goal_area(area_id, name)
                .await
                .map_err(to_js_error)?,
        )
    }

    pub async fn delete_goal_area(&self, area_id: &str) -> Result<JsValue, JsValue> {
        to_js_json(
            &self
                .inner
                .delete_goal_area(area_id)
                .await
                .map_err(to_js_error)?,
        )
    }

    pub async fn create_goal(&self, req_json: &str) -> Result<JsValue, JsValue> {
        let req: GoalReq = from_json_str(req_json)?;
        to_js_json(&self.inner.create_goal(req).await.map_err(to_js_error)?)
    }

    pub async fn update_goal(&self, goal_id: &str, req_json: &str) -> Result<JsValue, JsValue> {
        let req: GoalReq = from_json_str(req_json)?;
        to_js_json(
            &self
                .inner
                .update_goal(goal_id, req)
                .await
                .map_err(to_js_error)?,
        )
    }

    pub async fn set_goal_completed(
        &self,
        goal_id: &str,
        completed: bool,
    ) -> Result<JsValue, JsValue> {
        to_js_json(
            &self
                .inner
                .set_goal_completed(goal_id, completed)
                .await
                .map_err(to_js_error)?,
        )
    }

    pub async fn archive_goal(&self, goal_id: &str) -> Result<JsValue, JsValue> {
        to_js_json(
            &self
                .inner
                .archive_goal(goal_id)
                .await
                .map_err(to_js_error)?,
        )
    }

    pub async fn delete_goal(&self, goal_id: &str) -> Result<JsValue, JsValue> {
        to_js_json(&self.inner.delete_goal(goal_id).await.map_err(to_js_error)?)
    }

    pub async fn reorder_goals(
        &self,
        source_goal_id: &str,
        target_goal_id: &str,
    ) -> Result<JsValue, JsValue> {
        to_js_json(
            &self
                .inner
                .reorder_goals(source_goal_id, target_goal_id)
                .await
                .map_err(to_js_error)?,
        )
    }

    pub async fn create_day_mode(&self, req_json: &str) -> Result<JsValue, JsValue> {
        let req: DayModeReq = from_json_str(req_json)?;
        to_js_json(&self.inner.create_day_mode(req).await.map_err(to_js_error)?)
    }

    pub async fn update_day_mode(&self, mode_id: &str, req_json: &str) -> Result<JsValue, JsValue> {
        let req: DayModeReq = from_json_str(req_json)?;
        to_js_json(
            &self
                .inner
                .update_day_mode(mode_id, req)
                .await
                .map_err(to_js_error)?,
        )
    }

    pub async fn delete_day_mode(&self, mode_id: &str) -> Result<JsValue, JsValue> {
        to_js_json(
            &self
                .inner
                .delete_day_mode(mode_id)
                .await
                .map_err(to_js_error)?,
        )
    }

    pub async fn create_block_template(&self, req_json: &str) -> Result<JsValue, JsValue> {
        let req: BlockTemplateReq = from_json_str(req_json)?;
        to_js_json(
            &self
                .inner
                .create_block_template(req)
                .await
                .map_err(to_js_error)?,
        )
    }

    pub async fn update_block_template(
        &self,
        template_id: &str,
        req_json: &str,
    ) -> Result<JsValue, JsValue> {
        let req: BlockTemplateReq = from_json_str(req_json)?;
        to_js_json(
            &self
                .inner
                .update_block_template(template_id, req)
                .await
                .map_err(to_js_error)?,
        )
    }

    pub async fn delete_block_template(&self, template_id: &str) -> Result<JsValue, JsValue> {
        to_js_json(
            &self
                .inner
                .delete_block_template(template_id)
                .await
                .map_err(to_js_error)?,
        )
    }

    pub async fn add_mode_block(&self, req_json: &str) -> Result<JsValue, JsValue> {
        let req: AddModeBlockReq = from_json_str(req_json)?;
        to_js_json(&self.inner.add_mode_block(req).await.map_err(to_js_error)?)
    }

    pub async fn update_mode_block_time(
        &self,
        block_id: &str,
        start_minute: i32,
        end_minute: i32,
    ) -> Result<JsValue, JsValue> {
        to_js_json(
            &self
                .inner
                .update_mode_block_time(block_id, start_minute, end_minute)
                .await
                .map_err(to_js_error)?,
        )
    }

    pub async fn update_mode_block(&self, req_json: &str) -> Result<JsValue, JsValue> {
        let req: UpdateModeBlockReq = from_json_str(req_json)?;
        to_js_json(
            &self
                .inner
                .update_mode_block(req)
                .await
                .map_err(to_js_error)?,
        )
    }

    pub async fn delete_mode_block(&self, block_id: &str) -> Result<JsValue, JsValue> {
        to_js_json(
            &self
                .inner
                .delete_mode_block(block_id)
                .await
                .map_err(to_js_error)?,
        )
    }

    pub async fn create_habit(&self, req_json: &str) -> Result<JsValue, JsValue> {
        let req: HabitReq = from_json_str(req_json)?;
        to_js_json(&self.inner.create_habit(req).await.map_err(to_js_error)?)
    }

    pub async fn update_habit(&self, habit_id: &str, req_json: &str) -> Result<JsValue, JsValue> {
        let req: HabitReq = from_json_str(req_json)?;
        to_js_json(
            &self
                .inner
                .update_habit(habit_id, req)
                .await
                .map_err(to_js_error)?,
        )
    }

    pub async fn archive_habit(&self, habit_id: &str) -> Result<JsValue, JsValue> {
        to_js_json(
            &self
                .inner
                .archive_habit(habit_id)
                .await
                .map_err(to_js_error)?,
        )
    }

    pub async fn reorder_habits(
        &self,
        source_habit_id: &str,
        target_habit_id: &str,
    ) -> Result<JsValue, JsValue> {
        to_js_json(
            &self
                .inner
                .reorder_habits(source_habit_id, target_habit_id)
                .await
                .map_err(to_js_error)?,
        )
    }

    pub async fn save_kaizen_review(&self, req_json: &str) -> Result<JsValue, JsValue> {
        let req: SaveReviewReq = from_json_str(req_json)?;
        to_js_json(
            &self
                .inner
                .save_kaizen_review(req)
                .await
                .map_err(to_js_error)?,
        )
    }

    pub fn compute_drag_move(&self, req_json: &str) -> Result<JsValue, JsValue> {
        let req: DragCalcReq = from_json_str(req_json)?;
        to_js_json(&InnerController::compute_drag_move(&req))
    }

    pub fn compute_resize_start(&self, req_json: &str) -> Result<JsValue, JsValue> {
        let req: DragCalcReq = from_json_str(req_json)?;
        to_js_json(&InnerController::compute_resize_start(&req))
    }

    pub fn compute_resize_end(&self, req_json: &str) -> Result<JsValue, JsValue> {
        let req: DragCalcReq = from_json_str(req_json)?;
        to_js_json(&InnerController::compute_resize_end(&req))
    }
}
