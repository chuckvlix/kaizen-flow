//! Hexagonal port traits and transport-neutral records shared by all adapters.

use std::future::Future;

use kaizen_domain::{
    BlockTemplate, DayBlock, DayInstance, DayMode, Goal, GoalArea, Habit, HabitLog, KaizenReview,
    ModeBlock, SyncMetadata, SyncState, SyncTable,
};

use crate::error::AppError;

/// Conditional `Send` bound: enforced on native targets, relaxed on `wasm32`.
#[cfg(not(target_arch = "wasm32"))]
pub trait MaybeSend: Send {}
#[cfg(not(target_arch = "wasm32"))]
impl<T: Send> MaybeSend for T {}

/// Conditional `Send` bound: enforced on native targets, relaxed on `wasm32`.
#[cfg(target_arch = "wasm32")]
pub trait MaybeSend {}
#[cfg(target_arch = "wasm32")]
impl<T> MaybeSend for T {}

/// Conditional `Sync` bound: enforced on native targets, relaxed on `wasm32`.
#[cfg(not(target_arch = "wasm32"))]
pub trait MaybeSync: Sync {}
#[cfg(not(target_arch = "wasm32"))]
impl<T: Sync> MaybeSync for T {}

/// Conditional `Sync` bound: enforced on native targets, relaxed on `wasm32`.
#[cfg(target_arch = "wasm32")]
pub trait MaybeSync {}
#[cfg(target_arch = "wasm32")]
impl<T> MaybeSync for T {}

/// Sum type wrapping any synced v5 domain entity crossing storage or remote ports.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SyncRecord {
    GoalArea(GoalArea),
    DayMode(DayMode),
    Goal(Goal),
    BlockTemplate(BlockTemplate),
    ModeBlock(ModeBlock),
    DayInstance(DayInstance),
    DayBlock(DayBlock),
    Habit(Habit),
    HabitLog(HabitLog),
    KaizenReview(KaizenReview),
}

impl SyncRecord {
    pub const fn table(&self) -> SyncTable {
        match self {
            Self::GoalArea(_) => SyncTable::GoalAreas,
            Self::DayMode(_) => SyncTable::DayModes,
            Self::Goal(_) => SyncTable::Goals,
            Self::BlockTemplate(_) => SyncTable::BlockTemplates,
            Self::ModeBlock(_) => SyncTable::ModeBlocks,
            Self::DayInstance(_) => SyncTable::DayInstances,
            Self::DayBlock(_) => SyncTable::DayBlocks,
            Self::Habit(_) => SyncTable::Habits,
            Self::HabitLog(_) => SyncTable::HabitLogs,
            Self::KaizenReview(_) => SyncTable::KaizenReviews,
        }
    }

    pub const fn meta(&self) -> &SyncMetadata {
        match self {
            Self::GoalArea(r) => &r.meta,
            Self::DayMode(r) => &r.meta,
            Self::Goal(r) => &r.meta,
            Self::BlockTemplate(r) => &r.meta,
            Self::ModeBlock(r) => &r.meta,
            Self::DayInstance(r) => &r.meta,
            Self::DayBlock(r) => &r.meta,
            Self::Habit(r) => &r.meta,
            Self::HabitLog(r) => &r.meta,
            Self::KaizenReview(r) => &r.meta,
        }
    }

    pub const fn meta_mut(&mut self) -> &mut SyncMetadata {
        match self {
            Self::GoalArea(r) => &mut r.meta,
            Self::DayMode(r) => &mut r.meta,
            Self::Goal(r) => &mut r.meta,
            Self::BlockTemplate(r) => &mut r.meta,
            Self::ModeBlock(r) => &mut r.meta,
            Self::DayInstance(r) => &mut r.meta,
            Self::DayBlock(r) => &mut r.meta,
            Self::Habit(r) => &mut r.meta,
            Self::HabitLog(r) => &mut r.meta,
            Self::KaizenReview(r) => &mut r.meta,
        }
    }

    pub fn id(&self) -> &str {
        &self.meta().id
    }

    pub fn user_id(&self) -> Option<&str> {
        self.meta().user_id.as_deref()
    }

    pub const fn updated_at(&self) -> i64 {
        self.meta().updated_at
    }

    pub const fn deleted_at(&self) -> Option<i64> {
        self.meta().deleted_at
    }

    pub const fn sync_state(&self) -> SyncState {
        self.meta().sync_state
    }

    pub fn set_owner_and_pending(&mut self, user_id: &str, updated_at: i64) {
        let meta = self.meta_mut();
        meta.user_id = Some(user_id.to_owned());
        meta.updated_at = updated_at;
        meta.sync_state = SyncState::Pending;
    }

    pub fn set_synced(&mut self) {
        self.meta_mut().sync_state = SyncState::Synced;
    }
}

/// Remote row carrying the server-assigned monotonic `sync_seq` watermark.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteSyncRecord {
    pub sync_seq: i64,
    pub record: SyncRecord,
}

/// Atomic storage mutation emitted by use cases and the sync engine.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StorageOp {
    UpsertRecord(SyncRecord),
    HardDeleteRecord {
        table: SyncTable,
        id: String,
    },
    MarkSyncedIfUnchanged {
        table: SyncTable,
        id: String,
        expected_updated_at: i64,
    },
    SetSyncMeta {
        key: String,
        value: String,
    },
    SetSyncMetaMaxInt {
        key: String,
        value: i64,
    },
    DeleteSyncMeta {
        key: String,
    },
    ClearAllTables,
}

/// Authenticated user summary.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuthUser {
    pub id: String,
    pub email: Option<String>,
}

/// Cached authentication session returned by [`AuthPort`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuthSession {
    pub access_token: String,
    pub refresh_token: String,
    pub expires_at_sec: i64,
    pub user: AuthUser,
}

/// Summary returned after one completed sync cycle.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SyncReport {
    pub pushed: usize,
    pub pulled: usize,
    pub pending_remaining: usize,
    pub last_synced_at: i64,
}

/// Lifecycle events emitted by [`crate::sync::SyncRunner`] for UI shells.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SyncEvent {
    Dirty {
        pending_count: usize,
    },
    SyncStarted,
    SyncSucceeded {
        report: SyncReport,
    },
    SyncFailed {
        message: String,
        pending_count: usize,
        retry_after_ms: Option<i64>,
    },
    Offline {
        pending_count: usize,
    },
}

/// Injectable monotonic/wall clock port.
pub trait ClockPort: MaybeSend + MaybeSync {
    fn now_ms(&self) -> i64;
}

/// Injectable ID generator (UUID v4 in production adapters, deterministic in tests).
pub trait IdGeneratorPort: MaybeSend + MaybeSync {
    fn next_id(&self) -> String;
}

/// Observer sink receiving synchronization lifecycle events.
pub trait SyncEventSink: MaybeSend + MaybeSync {
    fn emit(&self, event: SyncEvent);
}

/// Local offline-first persistence port implemented by SQLite (native) and OPFS/IndexedDB (web).
pub trait StoragePort: MaybeSend + MaybeSync {
    /// Lists every row in `table`, including soft-deleted tombstones.
    fn list_all_records(
        &self,
        table: SyncTable,
    ) -> impl Future<Output = Result<Vec<SyncRecord>, AppError>> + MaybeSend;

    /// Lists rows with `sync_state = 'pending'`.
    /// `deleted_only == Some(false)` returns active rows; `Some(true)` returns tombstones; `None` returns both.
    fn list_pending_records(
        &self,
        table: SyncTable,
        deleted_only: Option<bool>,
    ) -> impl Future<Output = Result<Vec<SyncRecord>, AppError>> + MaybeSend;

    /// Counts all rows currently marked `pending` across every synced table.
    fn count_pending_changes(&self) -> impl Future<Output = Result<usize, AppError>> + MaybeSend;

    /// Reads one entry from `sync_meta`.
    fn get_sync_meta(
        &self,
        key: &str,
    ) -> impl Future<Output = Result<Option<String>, AppError>> + MaybeSend;

    /// Reads all entries from `sync_meta`.
    fn get_all_sync_meta(
        &self,
    ) -> impl Future<Output = Result<Vec<(String, String)>, AppError>> + MaybeSend;

    /// Executes `ops` atomically (all-or-nothing transaction).
    fn apply_batch(
        &self,
        ops: Vec<StorageOp>,
    ) -> impl Future<Output = Result<(), AppError>> + MaybeSend;
}

/// Remote synchronization port (Supabase PostgREST in Phase 2).
pub trait RemoteSyncPort: MaybeSend + MaybeSync {
    /// Upserts a batch of records for `table` respecting the table's conflict target and RLS.
    fn upsert(
        &self,
        table: SyncTable,
        rows: Vec<RemoteSyncRecord>,
    ) -> impl Future<Output = Result<(), AppError>> + MaybeSend;

    /// Pulls rows with `sync_seq > since_sync_seq`, ordered ascending, up to `limit`.
    fn pull(
        &self,
        table: SyncTable,
        since_sync_seq: i64,
        limit: usize,
    ) -> impl Future<Output = Result<Vec<RemoteSyncRecord>, AppError>> + MaybeSend;
}

/// Authentication port (Supabase GoTrue in Phase 2).
///
/// Adapters must NOT blindly retry single-use rotating refresh tokens after
/// ambiguous transport failures.
pub trait AuthPort: MaybeSend + MaybeSync {
    fn current_session(
        &self,
        now_ms: i64,
    ) -> impl Future<Output = Result<Option<AuthSession>, AppError>> + MaybeSend;

    fn sign_in_with_password(
        &self,
        email: &str,
        password: &str,
        now_ms: i64,
    ) -> impl Future<Output = Result<AuthSession, AppError>> + MaybeSend;

    fn sign_out(&self, now_ms: i64) -> impl Future<Output = Result<(), AppError>> + MaybeSend;
}
