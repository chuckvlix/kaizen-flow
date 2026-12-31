//! Automatic Sans-I/O `SyncCoordinator` (debounce + single-flight + exponential backoff)
//! and async `SyncRunner` wrapper.

use std::sync::Mutex;

use crate::error::AppError;
use crate::ports::{ClockPort, RemoteSyncPort, StoragePort, SyncEvent, SyncEventSink, SyncReport};
use crate::sync::engine::sync_with_cloud;

/// Timing parameters controlling automatic background sync scheduling.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SyncPolicy {
    pub mutation_debounce_ms: i64,
    pub initial_backoff_ms: i64,
    pub max_backoff_ms: i64,
    pub min_foreground_interval_ms: i64,
}

impl Default for SyncPolicy {
    fn default() -> Self {
        Self {
            mutation_debounce_ms: 1_500,
            initial_backoff_ms: 2_000,
            max_backoff_ms: 60_000,
            min_foreground_interval_ms: 5_000,
        }
    }
}

/// High-level sync state exposed to UI shells.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SyncStatus {
    Idle,
    Pending,
    Syncing,
    Synced,
    Offline,
    Error,
}

/// Scheduling directive returned by the Sans-I/O coordinator for host runtimes
/// (JS `setTimeout`, Kotlin coroutines, or Android `WorkManager`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SyncDirective {
    None,
    ScheduleTimer { delay_ms: i64 },
    RunNow,
}

/// Pure deterministic state machine ensuring serialized single-flight synchronization.
#[derive(Debug, Clone)]
pub struct SyncCoordinator {
    policy: SyncPolicy,
    status: SyncStatus,
    in_flight: bool,
    dirty_while_in_flight: bool,
    resync_requested: bool,
    consecutive_failures: u32,
    last_success_at: Option<i64>,
    last_mutation_at: Option<i64>,
    scheduled_at: Option<i64>,
}

impl SyncCoordinator {
    pub fn new(policy: SyncPolicy) -> Self {
        Self {
            policy,
            status: SyncStatus::Idle,
            in_flight: false,
            dirty_while_in_flight: false,
            resync_requested: false,
            consecutive_failures: 0,
            last_success_at: None,
            last_mutation_at: None,
            scheduled_at: None,
        }
    }

    pub const fn status(&self) -> SyncStatus {
        self.status
    }

    pub const fn is_in_flight(&self) -> bool {
        self.in_flight
    }

    pub const fn consecutive_failures(&self) -> u32 {
        self.consecutive_failures
    }

    /// Computes exponential backoff: `initial * 2^(failures - 1)` capped at `max_backoff_ms`.
    fn backoff_delay_ms(&self) -> i64 {
        let exp = self.consecutive_failures.saturating_sub(1).min(20);
        let factor = 1i64 << exp;
        self.policy
            .initial_backoff_ms
            .saturating_mul(factor)
            .min(self.policy.max_backoff_ms)
    }

    /// Records a local mutation and coalesces rapid writes under `mutation_debounce_ms`.
    pub fn on_local_mutation(&mut self, now_ms: i64) -> SyncDirective {
        self.last_mutation_at = Some(now_ms);
        if self.in_flight {
            self.dirty_while_in_flight = true;
            return SyncDirective::None;
        }
        self.status = SyncStatus::Pending;
        self.scheduled_at = Some(now_ms + self.policy.mutation_debounce_ms);
        SyncDirective::ScheduleTimer {
            delay_ms: self.policy.mutation_debounce_ms,
        }
    }

    /// Handles app foreground / tab focus events respecting `min_foreground_interval_ms`.
    pub fn on_foreground(&mut self, now_ms: i64) -> SyncDirective {
        if self.in_flight {
            self.resync_requested = true;
            return SyncDirective::None;
        }
        if let Some(last) = self.last_success_at
            && now_ms.saturating_sub(last) < self.policy.min_foreground_interval_ms
        {
            return SyncDirective::None;
        }
        self.status = SyncStatus::Pending;
        SyncDirective::RunNow
    }

    /// Handles network reconnection: resets backoff and requests immediate sync.
    pub fn on_connectivity_restored(&mut self) -> SyncDirective {
        self.consecutive_failures = 0;
        self.scheduled_at = None;
        if self.in_flight {
            self.resync_requested = true;
            return SyncDirective::None;
        }
        self.status = SyncStatus::Pending;
        SyncDirective::RunNow
    }

    /// Handles an explicit user "Sync now" request: resets backoff and runs immediately.
    pub fn on_manual_sync(&mut self) -> SyncDirective {
        self.consecutive_failures = 0;
        self.scheduled_at = None;
        if self.in_flight {
            self.resync_requested = true;
            return SyncDirective::None;
        }
        self.status = SyncStatus::Pending;
        SyncDirective::RunNow
    }

    /// Handles a scheduled debounce or backoff timer firing.
    pub fn on_timer_fired(&mut self, now_ms: i64) -> SyncDirective {
        if self.in_flight {
            self.resync_requested = true;
            return SyncDirective::None;
        }
        if let Some(target) = self.scheduled_at
            && now_ms < target
        {
            return SyncDirective::ScheduleTimer {
                delay_ms: target - now_ms,
            };
        }
        self.scheduled_at = None;
        SyncDirective::RunNow
    }

    /// Transitions into `Syncing` if no cycle is already running (single-flight guard).
    pub fn begin_sync(&mut self) -> bool {
        if self.in_flight {
            return false;
        }
        self.in_flight = true;
        self.dirty_while_in_flight = false;
        self.resync_requested = false;
        self.scheduled_at = None;
        self.status = SyncStatus::Syncing;
        true
    }

    /// Completes an in-flight sync cycle cleanly.
    pub fn finish_sync_success(&mut self, now_ms: i64, pending_remaining: usize) -> SyncDirective {
        self.in_flight = false;
        self.consecutive_failures = 0;
        self.last_success_at = Some(now_ms);
        let needs_followup =
            self.dirty_while_in_flight || self.resync_requested || pending_remaining > 0;
        self.dirty_while_in_flight = false;
        self.resync_requested = false;

        if needs_followup {
            self.status = SyncStatus::Pending;
            self.scheduled_at = Some(now_ms + self.policy.mutation_debounce_ms);
            SyncDirective::ScheduleTimer {
                delay_ms: self.policy.mutation_debounce_ms,
            }
        } else {
            self.status = SyncStatus::Synced;
            SyncDirective::None
        }
    }

    /// Completes an in-flight sync cycle with failure and computes next backoff directive.
    pub fn finish_sync_failure(
        &mut self,
        now_ms: i64,
        is_offline: bool,
        is_auth_error: bool,
    ) -> SyncDirective {
        self.in_flight = false;
        self.dirty_while_in_flight = false;
        self.resync_requested = false;
        self.consecutive_failures = self.consecutive_failures.saturating_add(1);

        if is_auth_error {
            self.status = SyncStatus::Error;
            self.scheduled_at = None;
            return SyncDirective::None;
        }

        let delay = self.backoff_delay_ms();
        self.status = if is_offline {
            SyncStatus::Offline
        } else {
            SyncStatus::Error
        };
        self.scheduled_at = Some(now_ms + delay);
        SyncDirective::ScheduleTimer { delay_ms: delay }
    }
}

/// Outcome of one [`SyncRunner::run_sync_cycle`] call.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SyncCycleResult {
    pub executed: bool,
    pub report: Option<SyncReport>,
    pub error: Option<AppError>,
    pub next_directive: SyncDirective,
}

/// Async orchestrator wrapping [`SyncCoordinator`] with single-flight locking.
///
/// The internal `Mutex<SyncCoordinator>` is never held across an `.await` point.
pub struct SyncRunner<S, R, K, E> {
    coordinator: Mutex<SyncCoordinator>,
    storage: S,
    remote: R,
    clock: K,
    events: E,
}

impl<S, R, K, E> SyncRunner<S, R, K, E>
where
    S: StoragePort,
    R: RemoteSyncPort,
    K: ClockPort,
    E: SyncEventSink,
{
    pub fn new(policy: SyncPolicy, storage: S, remote: R, clock: K, events: E) -> Self {
        Self {
            coordinator: Mutex::new(SyncCoordinator::new(policy)),
            storage,
            remote,
            clock,
            events,
        }
    }

    pub fn storage(&self) -> &S {
        &self.storage
    }

    pub fn remote(&self) -> &R {
        &self.remote
    }

    pub fn status(&self) -> SyncStatus {
        self.coordinator
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .status()
    }

    pub async fn notify_local_mutation(&self) -> Result<SyncDirective, AppError> {
        let now_ms = self.clock.now_ms();
        let directive = self
            .coordinator
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .on_local_mutation(now_ms);
        let pending_count = self.storage.count_pending_changes().await?;
        self.events.emit(SyncEvent::Dirty { pending_count });
        Ok(directive)
    }

    pub fn notify_foreground(&self) -> SyncDirective {
        let now_ms = self.clock.now_ms();
        self.coordinator
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .on_foreground(now_ms)
    }

    pub fn notify_connectivity_restored(&self) -> SyncDirective {
        self.coordinator
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .on_connectivity_restored()
    }

    pub fn request_manual_sync(&self) -> SyncDirective {
        self.coordinator
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .on_manual_sync()
    }

    pub fn notify_timer_fired(&self) -> SyncDirective {
        let now_ms = self.clock.now_ms();
        self.coordinator
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .on_timer_fired(now_ms)
    }

    /// Runs a single-flight sync cycle against the remote store.
    pub async fn run_sync_cycle(&self, user_id: &str) -> SyncCycleResult {
        let acquired = self
            .coordinator
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .begin_sync();
        if !acquired {
            return SyncCycleResult {
                executed: false,
                report: None,
                error: None,
                next_directive: SyncDirective::None,
            };
        }

        self.events.emit(SyncEvent::SyncStarted);
        let started_ms = self.clock.now_ms();
        match sync_with_cloud(&self.storage, &self.remote, user_id, started_ms).await {
            Ok(report) => {
                let finish_ms = self.clock.now_ms();
                let next_directive = self
                    .coordinator
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .finish_sync_success(finish_ms, report.pending_remaining);
                self.events.emit(SyncEvent::SyncSucceeded {
                    report: report.clone(),
                });
                SyncCycleResult {
                    executed: true,
                    report: Some(report),
                    error: None,
                    next_directive,
                }
            }
            Err(err) => {
                let finish_ms = self.clock.now_ms();
                let is_offline = err.is_retryable_network();
                let is_auth = err.is_auth_expired();
                let next_directive = self
                    .coordinator
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .finish_sync_failure(finish_ms, is_offline, is_auth);
                let pending_count = self.storage.count_pending_changes().await.unwrap_or(0);
                let retry_after_ms = match next_directive {
                    SyncDirective::ScheduleTimer { delay_ms } => Some(delay_ms),
                    _ => None,
                };
                if is_offline {
                    self.events.emit(SyncEvent::Offline { pending_count });
                } else {
                    self.events.emit(SyncEvent::SyncFailed {
                        message: err.to_string(),
                        pending_count,
                        retry_after_ms,
                    });
                }
                SyncCycleResult {
                    executed: true,
                    report: None,
                    error: Some(err),
                    next_directive,
                }
            }
        }
    }
}
