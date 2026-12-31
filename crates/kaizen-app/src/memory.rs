//! Safe, zero-dependency in-memory adapters and minimal async test harness.

use std::collections::{BTreeMap, VecDeque};
use std::future::Future;
use std::pin::pin;
use std::sync::atomic::{AtomicI64, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll, Waker};

use kaizen_domain::SyncTable;

use crate::error::AppError;
use crate::ports::{
    AuthPort, AuthSession, AuthUser, ClockPort, IdGeneratorPort, RemoteSyncPort, RemoteSyncRecord,
    StorageOp, StoragePort, SyncEvent, SyncEventSink, SyncRecord,
};

/// Polls an immediately-ready future synchronously without unsafe code or external executors.
pub fn block_on_ready<F: Future>(future: F) -> F::Output {
    let waker = Waker::noop();
    let mut cx = Context::from_waker(waker);
    let mut pinned = pin!(future);
    match pinned.as_mut().poll(&mut cx) {
        Poll::Ready(out) => out,
        Poll::Pending => panic!("future unexpectedly yielded Poll::Pending in block_on_ready"),
    }
}

/// Deterministic manual gate to suspend an async operation inside single-flight tests.
#[derive(Clone, Default)]
pub struct ManualGate {
    state: Arc<Mutex<GateState>>,
}

#[derive(Default)]
struct GateState {
    open: bool,
    wakers: Vec<Waker>,
}

impl ManualGate {
    pub fn closed() -> Self {
        Self::default()
    }

    pub fn open(&self) {
        let wakers = {
            let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
            st.open = true;
            std::mem::take(&mut st.wakers)
        };
        for waker in wakers {
            waker.wake();
        }
    }

    pub fn wait(&self) -> impl Future<Output = ()> + Send + 'static {
        let state = Arc::clone(&self.state);
        std::future::poll_fn(move |cx| {
            let mut st = state.lock().unwrap_or_else(|e| e.into_inner());
            if st.open {
                Poll::Ready(())
            } else {
                st.wakers.push(cx.waker().clone());
                Poll::Pending
            }
        })
    }
}

/// Single manual poll step returning `Poll::Ready` or `Poll::Pending` safely.
pub fn poll_once<F: Future + Unpin>(future: &mut F) -> Poll<F::Output> {
    let waker = Waker::noop();
    let mut cx = Context::from_waker(waker);
    std::pin::Pin::new(future).poll(&mut cx)
}

/// Thread-safe fake clock backed by an `AtomicI64`.
#[derive(Clone)]
pub struct FakeClock {
    now_ms: Arc<AtomicI64>,
}

impl FakeClock {
    pub fn new(initial_ms: i64) -> Self {
        Self {
            now_ms: Arc::new(AtomicI64::new(initial_ms)),
        }
    }

    pub fn advance(&self, delta_ms: i64) {
        self.now_ms.fetch_add(delta_ms, Ordering::SeqCst);
    }

    pub fn set(&self, ms: i64) {
        self.now_ms.store(ms, Ordering::SeqCst);
    }
}

impl ClockPort for FakeClock {
    fn now_ms(&self) -> i64 {
        self.now_ms.load(Ordering::SeqCst)
    }
}

/// Deterministic prefixed sequential ID generator for tests.
#[derive(Clone)]
pub struct SequentialIdGenerator {
    prefix: String,
    counter: Arc<AtomicU64>,
}

impl SequentialIdGenerator {
    pub fn new(prefix: &str) -> Self {
        Self {
            prefix: prefix.to_owned(),
            counter: Arc::new(AtomicU64::new(1)),
        }
    }
}

impl IdGeneratorPort for SequentialIdGenerator {
    fn next_id(&self) -> String {
        let n = self.counter.fetch_add(1, Ordering::SeqCst);
        format!("{}-{n:04}", self.prefix)
    }
}

/// Event sink recording every emitted [`SyncEvent`] for assertions.
#[derive(Clone, Default)]
pub struct RecordingEventSink {
    events: Arc<Mutex<Vec<SyncEvent>>>,
}

impl RecordingEventSink {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn events(&self) -> Vec<SyncEvent> {
        self.events
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    pub fn clear(&self) {
        self.events
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clear();
    }
}

impl SyncEventSink for RecordingEventSink {
    fn emit(&self, event: SyncEvent) {
        self.events
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .push(event);
    }
}

#[derive(Clone, Default)]
struct MemoryDb {
    tables: BTreeMap<SyncTable, BTreeMap<String, SyncRecord>>,
    sync_meta: BTreeMap<String, String>,
}

/// Atomic in-memory [`StoragePort`] simulating SQLite transactions via clone-on-write.
#[derive(Clone, Default)]
pub struct InMemoryStorage {
    db: Arc<Mutex<MemoryDb>>,
}

impl InMemoryStorage {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn snapshot_table(&self, table: SyncTable) -> Vec<SyncRecord> {
        self.db
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .tables
            .get(&table)
            .map(|m| m.values().cloned().collect())
            .unwrap_or_default()
    }
}

impl StoragePort for InMemoryStorage {
    async fn list_all_records(&self, table: SyncTable) -> Result<Vec<SyncRecord>, AppError> {
        Ok(self.snapshot_table(table))
    }

    async fn list_pending_records(
        &self,
        table: SyncTable,
        deleted_only: Option<bool>,
    ) -> Result<Vec<SyncRecord>, AppError> {
        let rows = self
            .snapshot_table(table)
            .into_iter()
            .filter(|r| {
                if r.sync_state() != kaizen_domain::SyncState::Pending {
                    return false;
                }
                match deleted_only {
                    Some(true) => r.deleted_at().is_some(),
                    Some(false) => r.deleted_at().is_none(),
                    None => true,
                }
            })
            .collect();
        Ok(rows)
    }

    async fn count_pending_changes(&self) -> Result<usize, AppError> {
        let db = self.db.lock().unwrap_or_else(|e| e.into_inner());
        let count = db
            .tables
            .values()
            .flat_map(|m| m.values())
            .filter(|r| r.sync_state() == kaizen_domain::SyncState::Pending)
            .count();
        Ok(count)
    }

    async fn get_sync_meta(&self, key: &str) -> Result<Option<String>, AppError> {
        Ok(self
            .db
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .sync_meta
            .get(key)
            .cloned())
    }

    async fn get_all_sync_meta(&self) -> Result<Vec<(String, String)>, AppError> {
        Ok(self
            .db
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .sync_meta
            .iter()
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect())
    }

    async fn apply_batch(&self, ops: Vec<StorageOp>) -> Result<(), AppError> {
        let mut guard = self.db.lock().unwrap_or_else(|e| e.into_inner());
        let mut draft = guard.clone();
        for op in ops {
            match op {
                StorageOp::UpsertRecord(rec) => {
                    draft
                        .tables
                        .entry(rec.table())
                        .or_default()
                        .insert(rec.id().to_owned(), rec);
                }
                StorageOp::HardDeleteRecord { table, id } => {
                    if let Some(m) = draft.tables.get_mut(&table) {
                        m.remove(&id);
                    }
                }
                StorageOp::MarkSyncedIfUnchanged {
                    table,
                    id,
                    expected_updated_at,
                } => {
                    if let Some(m) = draft.tables.get_mut(&table)
                        && let Some(rec) = m.get_mut(&id)
                        && rec.updated_at() == expected_updated_at
                    {
                        rec.set_synced();
                    }
                }
                StorageOp::SetSyncMeta { key, value } => {
                    draft.sync_meta.insert(key, value);
                }
                StorageOp::SetSyncMetaMaxInt { key, value } => {
                    let prev = draft
                        .sync_meta
                        .get(&key)
                        .and_then(|v| v.parse::<i64>().ok())
                        .unwrap_or(0);
                    draft.sync_meta.insert(key, prev.max(value).to_string());
                }
                StorageOp::DeleteSyncMeta { key } => {
                    draft.sync_meta.remove(&key);
                }
                StorageOp::ClearAllTables => {
                    draft.tables.clear();
                }
            }
        }
        *guard = draft;
        Ok(())
    }
}

#[derive(Default)]
struct RemoteState {
    next_seq: i64,
    tables: BTreeMap<SyncTable, BTreeMap<String, RemoteSyncRecord>>,
    injected_failures: VecDeque<AppError>,
    pull_calls: usize,
    upsert_calls: usize,
    max_upsert_chunk: usize,
    pull_gate: Option<ManualGate>,
}

/// In-memory [`RemoteSyncPort`] simulating Postgres `sync_seq`, server LWW triggers,
/// natural-key canonical ID preservation, FK checks, and active-child delete guards.
#[derive(Clone, Default)]
pub struct InMemoryRemoteSync {
    state: Arc<Mutex<RemoteState>>,
}

impl InMemoryRemoteSync {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn fail_next_with(&self, err: AppError) {
        self.state
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .injected_failures
            .push_back(err);
    }

    pub fn set_pull_gate(&self, gate: Option<ManualGate>) {
        self.state
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .pull_gate = gate;
    }

    pub fn pull_calls(&self) -> usize {
        self.state
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .pull_calls
    }

    pub fn upsert_calls(&self) -> usize {
        self.state
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .upsert_calls
    }

    pub fn max_upsert_chunk(&self) -> usize {
        self.state
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .max_upsert_chunk
    }

    /// Directly seeds a remote record (simulating another device writing to Supabase).
    pub fn seed_remote(&self, record: SyncRecord) -> Result<i64, AppError> {
        let table = record.table();
        let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let seq = apply_remote_upsert(&mut st, table, record)?;
        Ok(seq.unwrap_or(st.next_seq))
    }

    pub fn snapshot_table(&self, table: SyncTable) -> Vec<RemoteSyncRecord> {
        self.state
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .tables
            .get(&table)
            .map(|m| m.values().cloned().collect())
            .unwrap_or_default()
    }
}

fn natural_key(rec: &SyncRecord) -> Option<String> {
    let uid = rec.user_id().unwrap_or("");
    match rec {
        SyncRecord::DayInstance(di) => Some(format!("{uid}\0{}", di.date_key)),
        SyncRecord::HabitLog(l) => Some(format!("{uid}\0{}\0{}", l.habit_id, l.date_key)),
        SyncRecord::KaizenReview(kr) => Some(format!("{uid}\0{}", kr.week_start_key)),
        _ => None,
    }
}

fn fk_exists(st: &RemoteState, table: SyncTable, id: &str) -> bool {
    st.tables
        .get(&table)
        .is_some_and(|rows| rows.contains_key(id))
}

fn check_foreign_keys(st: &RemoteState, rec: &SyncRecord) -> Result<(), AppError> {
    let table = rec.table();
    let missing = |parent: SyncTable, id: &str| AppError::ForeignKeyViolation {
        table,
        detail: format!("missing {} id={id}", parent.as_str()),
    };
    match rec {
        SyncRecord::Goal(g) => {
            if !fk_exists(st, SyncTable::GoalAreas, &g.area_id) {
                return Err(missing(SyncTable::GoalAreas, &g.area_id));
            }
        }
        SyncRecord::BlockTemplate(t) => {
            if !fk_exists(st, SyncTable::GoalAreas, &t.area_id) {
                return Err(missing(SyncTable::GoalAreas, &t.area_id));
            }
            if let Some(gid) = t.goal_id.as_deref()
                && !fk_exists(st, SyncTable::Goals, gid)
            {
                return Err(missing(SyncTable::Goals, gid));
            }
        }
        SyncRecord::ModeBlock(mb) => {
            if !fk_exists(st, SyncTable::DayModes, &mb.mode_id) {
                return Err(missing(SyncTable::DayModes, &mb.mode_id));
            }
            if let Some(tid) = mb.template_id.as_deref()
                && !fk_exists(st, SyncTable::BlockTemplates, tid)
            {
                return Err(missing(SyncTable::BlockTemplates, tid));
            }
            if let Some(gid) = mb.goal_id.as_deref()
                && !fk_exists(st, SyncTable::Goals, gid)
            {
                return Err(missing(SyncTable::Goals, gid));
            }
        }
        SyncRecord::DayInstance(di) => {
            if let Some(mid) = di.mode_id.as_deref()
                && !fk_exists(st, SyncTable::DayModes, mid)
            {
                return Err(missing(SyncTable::DayModes, mid));
            }
        }
        SyncRecord::DayBlock(b) => {
            if let Some(gid) = b.goal_id.as_deref()
                && !fk_exists(st, SyncTable::Goals, gid)
            {
                return Err(missing(SyncTable::Goals, gid));
            }
        }
        SyncRecord::HabitLog(l) => {
            if !fk_exists(st, SyncTable::Habits, &l.habit_id) {
                return Err(missing(SyncTable::Habits, &l.habit_id));
            }
        }
        SyncRecord::GoalArea(_)
        | SyncRecord::DayMode(_)
        | SyncRecord::Habit(_)
        | SyncRecord::KaizenReview(_) => {}
    }
    Ok(())
}

fn check_active_child_soft_delete_guard(
    st: &RemoteState,
    existing: &SyncRecord,
    incoming: &SyncRecord,
) -> Result<(), AppError> {
    // Postgres triggers fire only on UPDATE transitioning deleted_at NULL -> NOT NULL.
    if !(existing.deleted_at().is_none() && incoming.deleted_at().is_some()) {
        return Ok(());
    }
    match incoming {
        SyncRecord::GoalArea(area) => {
            let has_active_goal = st.tables.get(&SyncTable::Goals).is_some_and(|rows| {
                rows.values().any(|r| match &r.record {
                    SyncRecord::Goal(g) => g.meta.is_active() && g.area_id == area.meta.id,
                    _ => false,
                })
            });
            let has_active_tpl = st
                .tables
                .get(&SyncTable::BlockTemplates)
                .is_some_and(|rows| {
                    rows.values().any(|r| match &r.record {
                        SyncRecord::BlockTemplate(t) => {
                            t.meta.is_active() && t.area_id == area.meta.id
                        }
                        _ => false,
                    })
                });
            if has_active_goal || has_active_tpl {
                return Err(AppError::ForeignKeyViolation {
                    table: SyncTable::GoalAreas,
                    detail: format!(
                        "goal_area {} still referenced by active child",
                        area.meta.id
                    ),
                });
            }
        }
        SyncRecord::BlockTemplate(tpl) => {
            let has_active_mb = st.tables.get(&SyncTable::ModeBlocks).is_some_and(|rows| {
                rows.values().any(|r| match &r.record {
                    SyncRecord::ModeBlock(mb) => {
                        mb.meta.is_active()
                            && mb.template_id.as_deref() == Some(tpl.meta.id.as_str())
                    }
                    _ => false,
                })
            });
            if has_active_mb {
                return Err(AppError::ForeignKeyViolation {
                    table: SyncTable::BlockTemplates,
                    detail: format!(
                        "block_template {} still referenced by active mode_block",
                        tpl.meta.id
                    ),
                });
            }
        }
        _ => {}
    }
    Ok(())
}

fn apply_remote_upsert(
    st: &mut RemoteState,
    table: SyncTable,
    mut record: SyncRecord,
) -> Result<Option<i64>, AppError> {
    check_foreign_keys(st, &record)?;

    let existing_id = if table.has_natural_key() {
        let nk = natural_key(&record);
        st.tables.get(&table).and_then(|rows| {
            rows.values()
                .find(|r| r.record.id() == record.id() || natural_key(&r.record) == nk)
                .map(|r| r.record.id().to_owned())
        })
    } else {
        st.tables
            .get(&table)
            .and_then(|rows| rows.get(record.id()).map(|r| r.record.id().to_owned()))
    };

    if let Some(eid) = existing_id
        && let Some(existing) = st
            .tables
            .get(&table)
            .and_then(|rows| rows.get(&eid))
            .map(|r| r.record.clone())
    {
        // Server LWW trigger: ignore strictly older updates; equal timestamps apply.
        if record.updated_at() < existing.updated_at() {
            return Ok(None);
        }
        check_active_child_soft_delete_guard(st, &existing, &record)?;
        if table.has_natural_key() {
            record.meta_mut().id = existing.id().to_owned();
        }
    }

    st.next_seq += 1;
    let seq = st.next_seq;
    record.set_synced();
    let id = record.id().to_owned();
    st.tables.entry(table).or_default().insert(
        id,
        RemoteSyncRecord {
            sync_seq: seq,
            record,
        },
    );
    Ok(Some(seq))
}

impl RemoteSyncPort for InMemoryRemoteSync {
    async fn upsert(&self, table: SyncTable, rows: Vec<RemoteSyncRecord>) -> Result<(), AppError> {
        let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        st.upsert_calls += 1;
        if rows.len() > st.max_upsert_chunk {
            st.max_upsert_chunk = rows.len();
        }
        if let Some(err) = st.injected_failures.pop_front() {
            return Err(err);
        }
        // Snapshot for transactional rollback on error.
        let backup = st.tables.clone();
        let backup_seq = st.next_seq;
        for item in rows {
            if let Err(err) = apply_remote_upsert(&mut st, table, item.record) {
                st.tables = backup;
                st.next_seq = backup_seq;
                return Err(err);
            }
        }
        Ok(())
    }

    async fn pull(
        &self,
        table: SyncTable,
        since_sync_seq: i64,
        limit: usize,
    ) -> Result<Vec<RemoteSyncRecord>, AppError> {
        let gate = {
            let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
            st.pull_calls += 1;
            if let Some(err) = st.injected_failures.pop_front() {
                return Err(err);
            }
            st.pull_gate.clone()
        };
        if let Some(g) = gate {
            g.wait().await;
        }
        let st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let mut rows: Vec<RemoteSyncRecord> = st
            .tables
            .get(&table)
            .map(|m| {
                m.values()
                    .filter(|r| r.sync_seq > since_sync_seq)
                    .cloned()
                    .collect()
            })
            .unwrap_or_default();
        rows.sort_by_key(|r| r.sync_seq);
        rows.truncate(limit);
        Ok(rows)
    }
}

/// Configurable in-memory [`AuthPort`] for unit and integration tests.
#[derive(Clone, Default)]
pub struct InMemoryAuth {
    session: Arc<Mutex<Option<AuthSession>>>,
    next_error: Arc<Mutex<Option<AppError>>>,
}

impl InMemoryAuth {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn set_session(&self, session: Option<AuthSession>) {
        *self.session.lock().unwrap_or_else(|e| e.into_inner()) = session;
    }

    pub fn fail_next_sign_in(&self, err: AppError) {
        *self.next_error.lock().unwrap_or_else(|e| e.into_inner()) = Some(err);
    }

    pub fn stub_session(user_id: &str, email: &str, now_ms: i64) -> AuthSession {
        AuthSession {
            access_token: format!("access-{user_id}"),
            refresh_token: format!("refresh-{user_id}"),
            expires_at_sec: now_ms / 1000 + 3600,
            user: AuthUser {
                id: user_id.to_owned(),
                email: Some(email.to_owned()),
            },
        }
    }
}

impl AuthPort for InMemoryAuth {
    async fn current_session(&self, _now_ms: i64) -> Result<Option<AuthSession>, AppError> {
        Ok(self
            .session
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone())
    }

    async fn sign_in_with_password(
        &self,
        email: &str,
        password: &str,
        now_ms: i64,
    ) -> Result<AuthSession, AppError> {
        if let Some(err) = self
            .next_error
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take()
        {
            return Err(err);
        }
        let clean = email.trim();
        if clean.is_empty() || !clean.contains('@') {
            return Err(AppError::Auth {
                status: 400,
                code: "invalid_email".to_owned(),
                message: "Enter a valid email address.".to_owned(),
            });
        }
        if password.is_empty() {
            return Err(AppError::Auth {
                status: 400,
                code: "empty_password".to_owned(),
                message: "Enter your password.".to_owned(),
            });
        }
        let existing = self
            .session
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let session = existing.unwrap_or_else(|| Self::stub_session("user-1", clean, now_ms));
        self.set_session(Some(session.clone()));
        Ok(session)
    }

    async fn sign_out(&self, _now_ms: i64) -> Result<(), AppError> {
        self.set_session(None);
        Ok(())
    }
}
