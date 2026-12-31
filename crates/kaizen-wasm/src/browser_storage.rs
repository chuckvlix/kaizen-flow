//! Atomic write-through IndexedDB `StoragePort` for WebAssembly (`wasm32`).

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::rc::Rc;

use kaizen_app::AppError;
use kaizen_app::ports::{StorageOp, StoragePort, SyncRecord};
use kaizen_domain::{
    BlockCategory, BlockColor, BlockStatus, BlockTemplate, DayBlock, DayInstance, DayMode,
    FrictionTag, Goal, GoalArea, GoalTargetUnit, Habit, HabitLog, KaizenReview, ModeBlock,
    SyncMetadata, SyncState, SyncTable,
};
use serde::{Deserialize, Serialize};
use wasm_bindgen::JsCast;
use wasm_bindgen::prelude::*;
use web_sys::{IdbDatabase, IdbObjectStore, IdbOpenDbRequest, IdbRequest, IdbTransactionMode};

const DB_NAME: &str = "kaizen_flow_v5";
const DB_VERSION: u32 = 1;
const STORE_RECORDS: &str = "records";
const STORE_META: &str = "sync_meta";

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredMetaDto {
    id: String,
    user_id: Option<String>,
    updated_at: i64,
    deleted_at: Option<i64>,
    sync_state: String,
}

impl StoredMetaDto {
    fn from_domain(m: &SyncMetadata) -> Self {
        Self {
            id: m.id.clone(),
            user_id: m.user_id.clone(),
            updated_at: m.updated_at,
            deleted_at: m.deleted_at,
            sync_state: m.sync_state.as_str().to_owned(),
        }
    }

    fn into_domain(self) -> SyncMetadata {
        SyncMetadata {
            id: self.id,
            user_id: self.user_id,
            updated_at: self.updated_at,
            deleted_at: self.deleted_at,
            sync_state: if self.sync_state == "synced" {
                SyncState::Synced
            } else {
                SyncState::Pending
            },
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", content = "data")]
enum StoredRecordDto {
    GoalArea {
        meta: StoredMetaDto,
        name: String,
        sort_order: i32,
    },
    DayMode {
        meta: StoredMetaDto,
        name: String,
        shutdown_minute: i32,
        weekdays: Vec<u8>,
        is_default: bool,
        sort_order: i32,
    },
    Goal {
        meta: StoredMetaDto,
        title: String,
        area_id: String,
        area: String,
        target_unit: String,
        weekly_target: i32,
        target_date: Option<String>,
        completed_at: Option<i64>,
        sort_order: i32,
        archived: bool,
    },
    BlockTemplate {
        meta: StoredMetaDto,
        title: String,
        area_id: String,
        is_rest: bool,
        goal_id: Option<String>,
        color: String,
        sort_order: i32,
    },
    ModeBlock {
        meta: StoredMetaDto,
        mode_id: String,
        template_id: Option<String>,
        title: String,
        category: String,
        color: String,
        start_minute: i32,
        end_minute: i32,
        goal_id: Option<String>,
        sort_order: i32,
    },
    DayInstance {
        meta: StoredMetaDto,
        date_key: String,
        mode_id: Option<String>,
        shutdown_minute: i32,
        shutdown_completed_at: Option<i64>,
        reflection_note: String,
    },
    DayBlock {
        meta: StoredMetaDto,
        date_key: String,
        source_mode_block_id: Option<String>,
        goal_id: Option<String>,
        title: String,
        category: String,
        color: String,
        start_minute: i32,
        end_minute: i32,
        status: String,
        actual_minutes: i32,
        moved_to_date: Option<String>,
        is_overtime: bool,
        friction_tag: Option<String>,
        friction_note: String,
    },
    Habit {
        meta: StoredMetaDto,
        title: String,
        weekly_target_days: i32,
        sort_order: i32,
        archived: bool,
    },
    HabitLog {
        meta: StoredMetaDto,
        habit_id: String,
        date_key: String,
        completed: bool,
    },
    KaizenReview {
        meta: StoredMetaDto,
        week_start_key: String,
        keep_note: String,
        adjust_note: String,
        completed_at: Option<i64>,
    },
}

impl StoredRecordDto {
    fn from_domain(rec: &SyncRecord) -> Self {
        match rec {
            SyncRecord::GoalArea(r) => Self::GoalArea {
                meta: StoredMetaDto::from_domain(&r.meta),
                name: r.name.clone(),
                sort_order: r.sort_order,
            },
            SyncRecord::DayMode(r) => Self::DayMode {
                meta: StoredMetaDto::from_domain(&r.meta),
                name: r.name.clone(),
                shutdown_minute: r.shutdown_minute,
                weekdays: r.weekdays.clone(),
                is_default: r.is_default,
                sort_order: r.sort_order,
            },
            SyncRecord::Goal(r) => Self::Goal {
                meta: StoredMetaDto::from_domain(&r.meta),
                title: r.title.clone(),
                area_id: r.area_id.clone(),
                area: r.area.clone(),
                target_unit: r.target_unit.as_str().to_owned(),
                weekly_target: r.weekly_target,
                target_date: r.target_date.clone(),
                completed_at: r.completed_at,
                sort_order: r.sort_order,
                archived: r.archived,
            },
            SyncRecord::BlockTemplate(r) => Self::BlockTemplate {
                meta: StoredMetaDto::from_domain(&r.meta),
                title: r.title.clone(),
                area_id: r.area_id.clone(),
                is_rest: r.is_rest,
                goal_id: r.goal_id.clone(),
                color: r.color.as_str().to_owned(),
                sort_order: r.sort_order,
            },
            SyncRecord::ModeBlock(r) => Self::ModeBlock {
                meta: StoredMetaDto::from_domain(&r.meta),
                mode_id: r.mode_id.clone(),
                template_id: r.template_id.clone(),
                title: r.title.clone(),
                category: r.category.as_str().to_owned(),
                color: r.color.as_str().to_owned(),
                start_minute: r.start_minute,
                end_minute: r.end_minute,
                goal_id: r.goal_id.clone(),
                sort_order: r.sort_order,
            },
            SyncRecord::DayInstance(r) => Self::DayInstance {
                meta: StoredMetaDto::from_domain(&r.meta),
                date_key: r.date_key.clone(),
                mode_id: r.mode_id.clone(),
                shutdown_minute: r.shutdown_minute,
                shutdown_completed_at: r.shutdown_completed_at,
                reflection_note: r.reflection_note.clone(),
            },
            SyncRecord::DayBlock(r) => Self::DayBlock {
                meta: StoredMetaDto::from_domain(&r.meta),
                date_key: r.date_key.clone(),
                source_mode_block_id: r.source_mode_block_id.clone(),
                goal_id: r.goal_id.clone(),
                title: r.title.clone(),
                category: r.category.as_str().to_owned(),
                color: r.color.as_str().to_owned(),
                start_minute: r.start_minute,
                end_minute: r.end_minute,
                status: r.status.as_str().to_owned(),
                actual_minutes: r.actual_minutes,
                moved_to_date: r.moved_to_date.clone(),
                is_overtime: r.is_overtime,
                friction_tag: r.friction_tag.map(|t| t.as_str().to_owned()),
                friction_note: r.friction_note.clone(),
            },
            SyncRecord::Habit(r) => Self::Habit {
                meta: StoredMetaDto::from_domain(&r.meta),
                title: r.title.clone(),
                weekly_target_days: r.weekly_target_days,
                sort_order: r.sort_order,
                archived: r.archived,
            },
            SyncRecord::HabitLog(r) => Self::HabitLog {
                meta: StoredMetaDto::from_domain(&r.meta),
                habit_id: r.habit_id.clone(),
                date_key: r.date_key.clone(),
                completed: r.completed,
            },
            SyncRecord::KaizenReview(r) => Self::KaizenReview {
                meta: StoredMetaDto::from_domain(&r.meta),
                week_start_key: r.week_start_key.clone(),
                keep_note: r.keep_note.clone(),
                adjust_note: r.adjust_note.clone(),
                completed_at: r.completed_at,
            },
        }
    }

    fn into_domain(self) -> SyncRecord {
        match self {
            Self::GoalArea {
                meta,
                name,
                sort_order,
            } => SyncRecord::GoalArea(GoalArea {
                meta: meta.into_domain(),
                name,
                sort_order,
            }),
            Self::DayMode {
                meta,
                name,
                shutdown_minute,
                weekdays,
                is_default,
                sort_order,
            } => SyncRecord::DayMode(DayMode {
                meta: meta.into_domain(),
                name,
                shutdown_minute,
                weekdays,
                is_default,
                sort_order,
            }),
            Self::Goal {
                meta,
                title,
                area_id,
                area,
                target_unit,
                weekly_target,
                target_date,
                completed_at,
                sort_order,
                archived,
            } => SyncRecord::Goal(Goal {
                meta: meta.into_domain(),
                title,
                area_id,
                area,
                target_unit: GoalTargetUnit::parse_or_minutes(&target_unit),
                weekly_target,
                target_date,
                completed_at,
                sort_order,
                archived,
            }),
            Self::BlockTemplate {
                meta,
                title,
                area_id,
                is_rest,
                goal_id,
                color,
                sort_order,
            } => SyncRecord::BlockTemplate(BlockTemplate {
                meta: meta.into_domain(),
                title,
                area_id,
                is_rest,
                goal_id,
                color: BlockColor::normalize(&color),
                sort_order,
            }),
            Self::ModeBlock {
                meta,
                mode_id,
                template_id,
                title,
                category,
                color,
                start_minute,
                end_minute,
                goal_id,
                sort_order,
            } => SyncRecord::ModeBlock(ModeBlock {
                meta: meta.into_domain(),
                mode_id,
                template_id,
                title,
                category: BlockCategory::parse_or_custom(&category),
                color: BlockColor::normalize(&color),
                start_minute,
                end_minute,
                goal_id,
                sort_order,
            }),
            Self::DayInstance {
                meta,
                date_key,
                mode_id,
                shutdown_minute,
                shutdown_completed_at,
                reflection_note,
            } => SyncRecord::DayInstance(DayInstance {
                meta: meta.into_domain(),
                date_key,
                mode_id,
                shutdown_minute,
                shutdown_completed_at,
                reflection_note,
            }),
            Self::DayBlock {
                meta,
                date_key,
                source_mode_block_id,
                goal_id,
                title,
                category,
                color,
                start_minute,
                end_minute,
                status,
                actual_minutes,
                moved_to_date,
                is_overtime,
                friction_tag,
                friction_note,
            } => SyncRecord::DayBlock(DayBlock {
                meta: meta.into_domain(),
                date_key,
                source_mode_block_id,
                goal_id,
                title,
                category: BlockCategory::parse_or_custom(&category),
                color: BlockColor::normalize(&color),
                start_minute,
                end_minute,
                status: BlockStatus::from_str_opt(&status).unwrap_or(BlockStatus::Planned),
                actual_minutes,
                moved_to_date,
                is_overtime,
                friction_tag: friction_tag.as_deref().and_then(FrictionTag::normalize),
                friction_note,
            }),
            Self::Habit {
                meta,
                title,
                weekly_target_days,
                sort_order,
                archived,
            } => SyncRecord::Habit(Habit {
                meta: meta.into_domain(),
                title,
                weekly_target_days,
                sort_order,
                archived,
            }),
            Self::HabitLog {
                meta,
                habit_id,
                date_key,
                completed,
            } => SyncRecord::HabitLog(HabitLog {
                meta: meta.into_domain(),
                habit_id,
                date_key,
                completed,
            }),
            Self::KaizenReview {
                meta,
                week_start_key,
                keep_note,
                adjust_note,
                completed_at,
            } => SyncRecord::KaizenReview(KaizenReview {
                meta: meta.into_domain(),
                week_start_key,
                keep_note,
                adjust_note,
                completed_at,
            }),
        }
    }
}

fn record_pk(table: SyncTable, id: &str) -> String {
    format!("{}:{id}", table.as_str())
}

fn js_err(err: JsValue) -> AppError {
    let msg = err
        .as_string()
        .or_else(|| {
            err.dyn_ref::<web_sys::DomException>()
                .map(web_sys::DomException::message)
        })
        .or_else(|| {
            js_sys::JSON::stringify(&err)
                .ok()
                .and_then(|s| s.as_string())
        })
        .unwrap_or_else(|| "IndexedDB error".to_owned());
    AppError::Storage(msg)
}

async fn open_idb() -> Result<IdbDatabase, AppError> {
    let window = web_sys::window().ok_or_else(|| AppError::Storage("missing window".to_owned()))?;
    let factory = window
        .indexed_db()
        .map_err(js_err)?
        .ok_or_else(|| AppError::Storage("IndexedDB unavailable in this browser".to_owned()))?;
    let req: IdbOpenDbRequest = factory.open_with_u32(DB_NAME, DB_VERSION).map_err(js_err)?;

    let on_upgrade = Closure::once(move |event: web_sys::Event| {
        let Some(target) = event.target() else {
            return;
        };
        let Ok(open_req) = target.dyn_into::<IdbOpenDbRequest>() else {
            return;
        };
        let Ok(val) = open_req.result() else {
            return;
        };
        let Ok(db) = val.dyn_into::<IdbDatabase>() else {
            return;
        };
        if !db.object_store_names().contains(STORE_RECORDS) {
            let _ = db.create_object_store(STORE_RECORDS);
        }
        if !db.object_store_names().contains(STORE_META) {
            let _ = db.create_object_store(STORE_META);
        }
    });
    req.set_onupgradeneeded(Some(on_upgrade.as_ref().unchecked_ref()));

    let promise = js_sys::Promise::new(&mut |resolve, reject| {
        let req_ok = req.clone();
        let reject_ok = reject.clone();
        let on_success = Closure::once(move |_event: web_sys::Event| match req_ok.result() {
            Ok(v) => {
                let _ = resolve.call1(&JsValue::UNDEFINED, &v);
            }
            Err(e) => {
                let _ = reject_ok.call1(&JsValue::UNDEFINED, &e);
            }
        });
        let req_err = req.clone();
        let on_error = Closure::once(move |_event: web_sys::Event| {
            let err = req_err
                .error()
                .ok()
                .flatten()
                .map(JsValue::from)
                .unwrap_or_else(|| JsValue::from_str("IndexedDB open failed"));
            let _ = reject.call1(&JsValue::UNDEFINED, &err);
        });
        req.set_onsuccess(Some(on_success.as_ref().unchecked_ref()));
        req.set_onerror(Some(on_error.as_ref().unchecked_ref()));
        on_success.forget();
        on_error.forget();
    });
    let result = wasm_bindgen_futures::JsFuture::from(promise)
        .await
        .map_err(js_err)?;
    on_upgrade.forget();
    result.dyn_into::<IdbDatabase>().map_err(js_err)
}

async fn idb_get_all_values(store: &IdbObjectStore) -> Result<Vec<String>, AppError> {
    let req: IdbRequest = store.get_all().map_err(js_err)?;
    let promise = js_sys::Promise::new(&mut |resolve, reject| {
        let req_ok = req.clone();
        let reject_ok = reject.clone();
        let on_success = Closure::once(move |_event: web_sys::Event| match req_ok.result() {
            Ok(v) => {
                let _ = resolve.call1(&JsValue::UNDEFINED, &v);
            }
            Err(e) => {
                let _ = reject_ok.call1(&JsValue::UNDEFINED, &e);
            }
        });
        let req_err = req.clone();
        let on_error = Closure::once(move |_event: web_sys::Event| {
            let err = req_err
                .error()
                .ok()
                .flatten()
                .map(JsValue::from)
                .unwrap_or_else(|| JsValue::from_str("IndexedDB read failed"));
            let _ = reject.call1(&JsValue::UNDEFINED, &err);
        });
        req.set_onsuccess(Some(on_success.as_ref().unchecked_ref()));
        req.set_onerror(Some(on_error.as_ref().unchecked_ref()));
        on_success.forget();
        on_error.forget();
    });
    let val = wasm_bindgen_futures::JsFuture::from(promise)
        .await
        .map_err(js_err)?;
    let arr = js_sys::Array::from(&val);
    let mut out = Vec::with_capacity(arr.length() as usize);
    for i in 0..arr.length() {
        if let Some(s) = arr.get(i).as_string() {
            out.push(s);
        }
    }
    Ok(out)
}

async fn idb_get_all_meta(store: &IdbObjectStore) -> Result<BTreeMap<String, String>, AppError> {
    let mut out = BTreeMap::new();
    let req = store.open_cursor().map_err(js_err)?;
    loop {
        let req_c = req.clone();
        let promise = js_sys::Promise::new(&mut |resolve, reject| {
            let req_ok = req_c.clone();
            let reject_ok = reject.clone();
            let on_success = Closure::once(move |_event: web_sys::Event| match req_ok.result() {
                Ok(v) => {
                    let _ = resolve.call1(&JsValue::UNDEFINED, &v);
                }
                Err(e) => {
                    let _ = reject_ok.call1(&JsValue::UNDEFINED, &e);
                }
            });
            let req_err = req_c.clone();
            let on_error = Closure::once(move |_event: web_sys::Event| {
                let err = req_err
                    .error()
                    .ok()
                    .flatten()
                    .map(JsValue::from)
                    .unwrap_or_else(|| JsValue::from_str("IndexedDB cursor failed"));
                let _ = reject.call1(&JsValue::UNDEFINED, &err);
            });
            req_c.set_onsuccess(Some(on_success.as_ref().unchecked_ref()));
            req_c.set_onerror(Some(on_error.as_ref().unchecked_ref()));
            on_success.forget();
            on_error.forget();
        });
        let cursor_val = wasm_bindgen_futures::JsFuture::from(promise)
            .await
            .map_err(js_err)?;
        if cursor_val.is_null() || cursor_val.is_undefined() {
            break;
        }
        let cursor: web_sys::IdbCursorWithValue = cursor_val.dyn_into().map_err(js_err)?;
        if let (Some(k), Some(v)) = (
            cursor.key().ok().and_then(|x| x.as_string()),
            cursor.value().ok().and_then(|x| x.as_string()),
        ) {
            out.insert(k, v);
        }
        cursor.continue_().map_err(js_err)?;
    }
    Ok(out)
}

#[derive(Default)]
struct CacheDb {
    tables: BTreeMap<SyncTable, BTreeMap<String, SyncRecord>>,
    meta: BTreeMap<String, String>,
}

/// Write-through IndexedDB `StoragePort`: commits in-memory cache ONLY after the atomic
/// IndexedDB `readwrite` transaction completes.
#[derive(Clone)]
pub struct IndexedDbStorage {
    db: IdbDatabase,
    cache: Rc<RefCell<CacheDb>>,
}

impl IndexedDbStorage {
    /// Opens `kaizen_flow_v5` IndexedDB and hydrates the in-memory read cache once.
    pub async fn open() -> Result<Self, AppError> {
        let db = open_idb().await?;
        let mut cache = CacheDb::default();

        let store_names = js_sys::Array::of2(
            &JsValue::from_str(STORE_RECORDS),
            &JsValue::from_str(STORE_META),
        );
        let tx = db
            .transaction_with_str_sequence_and_mode(&store_names, IdbTransactionMode::Readonly)
            .map_err(js_err)?;
        let rec_store = tx.object_store(STORE_RECORDS).map_err(js_err)?;
        let meta_store = tx.object_store(STORE_META).map_err(js_err)?;

        for raw in idb_get_all_values(&rec_store).await? {
            if let Ok(dto) = serde_json::from_str::<StoredRecordDto>(&raw) {
                let rec = dto.into_domain();
                cache
                    .tables
                    .entry(rec.table())
                    .or_default()
                    .insert(rec.id().to_owned(), rec);
            }
        }
        cache.meta = idb_get_all_meta(&meta_store).await?;

        Ok(Self {
            db,
            cache: Rc::new(RefCell::new(cache)),
        })
    }
}

impl StoragePort for IndexedDbStorage {
    async fn list_all_records(&self, table: SyncTable) -> Result<Vec<SyncRecord>, AppError> {
        Ok(self
            .cache
            .borrow()
            .tables
            .get(&table)
            .map(|m| m.values().cloned().collect())
            .unwrap_or_default())
    }

    async fn list_pending_records(
        &self,
        table: SyncTable,
        deleted_only: Option<bool>,
    ) -> Result<Vec<SyncRecord>, AppError> {
        Ok(self
            .cache
            .borrow()
            .tables
            .get(&table)
            .map(|m| {
                m.values()
                    .filter(|r| {
                        if r.sync_state() != SyncState::Pending {
                            return false;
                        }
                        match deleted_only {
                            Some(true) => r.deleted_at().is_some(),
                            Some(false) => r.deleted_at().is_none(),
                            None => true,
                        }
                    })
                    .cloned()
                    .collect()
            })
            .unwrap_or_default())
    }

    async fn count_pending_changes(&self) -> Result<usize, AppError> {
        Ok(self
            .cache
            .borrow()
            .tables
            .values()
            .flat_map(|m| m.values())
            .filter(|r| r.sync_state() == SyncState::Pending)
            .count())
    }

    async fn get_sync_meta(&self, key: &str) -> Result<Option<String>, AppError> {
        Ok(self.cache.borrow().meta.get(key).cloned())
    }

    async fn get_all_sync_meta(&self) -> Result<Vec<(String, String)>, AppError> {
        Ok(self
            .cache
            .borrow()
            .meta
            .iter()
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect())
    }

    async fn apply_batch(&self, ops: Vec<StorageOp>) -> Result<(), AppError> {
        if ops.is_empty() {
            return Ok(());
        }

        // Compute draft state first so any serialization error aborts before touching IDB.
        let mut draft_tables = self.cache.borrow().tables.clone();
        let mut draft_meta = self.cache.borrow().meta.clone();

        let store_names = js_sys::Array::of2(
            &JsValue::from_str(STORE_RECORDS),
            &JsValue::from_str(STORE_META),
        );
        let tx = self
            .db
            .transaction_with_str_sequence_and_mode(&store_names, IdbTransactionMode::Readwrite)
            .map_err(js_err)?;
        let rec_store = tx.object_store(STORE_RECORDS).map_err(js_err)?;
        let meta_store = tx.object_store(STORE_META).map_err(js_err)?;

        let stage_result: Result<(), AppError> = (|| {
            for op in ops {
                match op {
                    StorageOp::UpsertRecord(rec) => {
                        let pk = record_pk(rec.table(), rec.id());
                        let encoded = serde_json::to_string(&StoredRecordDto::from_domain(&rec))
                            .map_err(|e| AppError::Storage(format!("record encode failed: {e}")))?;
                        rec_store
                            .put_with_key(&JsValue::from_str(&encoded), &JsValue::from_str(&pk))
                            .map_err(js_err)?;
                        draft_tables
                            .entry(rec.table())
                            .or_default()
                            .insert(rec.id().to_owned(), rec);
                    }
                    StorageOp::HardDeleteRecord { table, id } => {
                        let pk = record_pk(table, &id);
                        rec_store.delete(&JsValue::from_str(&pk)).map_err(js_err)?;
                        if let Some(m) = draft_tables.get_mut(&table) {
                            m.remove(&id);
                        }
                    }
                    StorageOp::MarkSyncedIfUnchanged {
                        table,
                        id,
                        expected_updated_at,
                    } => {
                        if let Some(m) = draft_tables.get_mut(&table)
                            && let Some(rec) = m.get_mut(&id)
                            && rec.updated_at() == expected_updated_at
                        {
                            rec.set_synced();
                            let pk = record_pk(table, &id);
                            let encoded = serde_json::to_string(&StoredRecordDto::from_domain(rec))
                                .map_err(|e| {
                                    AppError::Storage(format!("record encode failed: {e}"))
                                })?;
                            rec_store
                                .put_with_key(&JsValue::from_str(&encoded), &JsValue::from_str(&pk))
                                .map_err(js_err)?;
                        }
                    }
                    StorageOp::SetSyncMeta { key, value } => {
                        meta_store
                            .put_with_key(&JsValue::from_str(&value), &JsValue::from_str(&key))
                            .map_err(js_err)?;
                        draft_meta.insert(key, value);
                    }
                    StorageOp::SetSyncMetaMaxInt { key, value } => {
                        let prev = draft_meta
                            .get(&key)
                            .and_then(|v| v.parse::<i64>().ok())
                            .unwrap_or(0);
                        let next = prev.max(value).to_string();
                        meta_store
                            .put_with_key(&JsValue::from_str(&next), &JsValue::from_str(&key))
                            .map_err(js_err)?;
                        draft_meta.insert(key, next);
                    }
                    StorageOp::DeleteSyncMeta { key } => {
                        meta_store
                            .delete(&JsValue::from_str(&key))
                            .map_err(js_err)?;
                        draft_meta.remove(&key);
                    }
                    StorageOp::ClearAllTables => {
                        rec_store.clear().map_err(js_err)?;
                        draft_tables.clear();
                    }
                }
            }
            Ok(())
        })();
        if let Err(err) = stage_result {
            let _ = tx.abort();
            return Err(err);
        }

        // Wait for atomic transaction completion before updating in-memory cache.
        let promise = js_sys::Promise::new(&mut |resolve, reject| {
            let on_complete = Closure::once(move |_event: web_sys::Event| {
                let _ = resolve.call1(&JsValue::UNDEFINED, &JsValue::TRUE);
            });
            let tx_err = tx.clone();
            let on_abort = Closure::once(move |_event: web_sys::Event| {
                let err = tx_err
                    .error()
                    .map(JsValue::from)
                    .unwrap_or_else(|| JsValue::from_str("IndexedDB transaction aborted"));
                let _ = reject.call1(&JsValue::UNDEFINED, &err);
            });
            tx.set_oncomplete(Some(on_complete.as_ref().unchecked_ref()));
            tx.set_onerror(Some(on_abort.as_ref().unchecked_ref()));
            tx.set_onabort(Some(on_abort.as_ref().unchecked_ref()));
            on_complete.forget();
            on_abort.forget();
        });
        wasm_bindgen_futures::JsFuture::from(promise)
            .await
            .map_err(js_err)?;

        let mut cache = self.cache.borrow_mut();
        cache.tables = draft_tables;
        cache.meta = draft_meta;
        Ok(())
    }
}
