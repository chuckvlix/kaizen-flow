//! Account lifecycle, sign-in with explicit sync reporting, and sign-out use cases.

use crate::error::AppError;
use crate::ports::{
    AuthPort, AuthSession, ClockPort, IdGeneratorPort, RemoteSyncPort, StoragePort, SyncEvent,
    SyncEventSink, SyncReport,
};
use crate::sync::{
    META_LAST_SYNCED_AT, META_OWNER_USER_ID, clear_local_user_data, sync_with_cloud,
};
use crate::use_cases::seeding::ensure_user_seeded;

/// Snapshot of local account and sync status for UI shells.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccountStatus {
    pub signed_in: bool,
    pub user_id: Option<String>,
    pub email: Option<String>,
    pub pending_count: usize,
    pub last_synced_at: i64,
}

/// Outcome returned by [`sign_in_and_sync`]; surfaces sync failures explicitly instead of swallowing them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SignInOutcome {
    pub session: AuthSession,
    pub sync_report: Option<SyncReport>,
    pub sync_error: Option<AppError>,
}

/// Returns current account status combining session metadata with pending outbox count.
pub async fn get_account_status<S: StoragePort, A: AuthPort, K: ClockPort>(
    storage: &S,
    auth: &A,
    clock: &K,
) -> Result<AccountStatus, AppError> {
    let session = auth.current_session(clock.now_ms()).await?;
    let pending_count = storage.count_pending_changes().await?;
    let last_synced_at = storage
        .get_sync_meta(META_LAST_SYNCED_AT)
        .await?
        .and_then(|s| s.parse::<i64>().ok())
        .unwrap_or(0);
    Ok(AccountStatus {
        signed_in: session.is_some(),
        user_id: session.as_ref().map(|s| s.user.id.clone()),
        email: session.as_ref().and_then(|s| s.user.email.clone()),
        pending_count,
        last_synced_at,
    })
}

/// Email/password credentials supplied to [`sign_in_and_sync`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Credentials<'a> {
    pub email: &'a str,
    pub password: &'a str,
}

/// Signs in, synchronizes first so existing accounts never duplicate starter seeds,
/// seeds only if empty, and explicitly surfaces any post-login sync error.
pub async fn sign_in_and_sync<
    S: StoragePort,
    R: RemoteSyncPort,
    A: AuthPort,
    K: ClockPort,
    I: IdGeneratorPort,
    E: SyncEventSink,
>(
    storage: &S,
    remote: &R,
    auth: &A,
    clock: &K,
    ids: &I,
    events: &E,
    credentials: Credentials<'_>,
) -> Result<SignInOutcome, AppError> {
    let session = auth
        .sign_in_with_password(credentials.email, credentials.password, clock.now_ms())
        .await?;
    let user_id = session.user.id.as_str();

    events.emit(SyncEvent::SyncStarted);
    match sync_with_cloud(storage, remote, user_id, clock.now_ms()).await {
        Ok(mut report) => {
            if ensure_user_seeded(storage, clock, ids, user_id, false).await? {
                match sync_with_cloud(storage, remote, user_id, clock.now_ms()).await {
                    Ok(second_report) => report = second_report,
                    Err(sync_err) => {
                        let pending_count = storage.count_pending_changes().await.unwrap_or(0);
                        if sync_err.is_retryable_network() {
                            events.emit(SyncEvent::Offline { pending_count });
                        } else {
                            events.emit(SyncEvent::SyncFailed {
                                message: sync_err.to_string(),
                                pending_count,
                                retry_after_ms: None,
                            });
                        }
                        return Ok(SignInOutcome {
                            session,
                            sync_report: None,
                            sync_error: Some(sync_err),
                        });
                    }
                }
            }
            events.emit(SyncEvent::SyncSucceeded {
                report: report.clone(),
            });
            Ok(SignInOutcome {
                session,
                sync_report: Some(report),
                sync_error: None,
            })
        }
        Err(sync_err) => {
            // Safe offline fallback: wipe prior user's data if accounts changed, then seed pristine fallback if empty.
            if let Some(prev_owner) = storage.get_sync_meta(META_OWNER_USER_ID).await?
                && !prev_owner.is_empty()
                && prev_owner != user_id
            {
                clear_local_user_data(storage).await?;
            }
            let _ = ensure_user_seeded(storage, clock, ids, user_id, true).await;
            let pending_count = storage.count_pending_changes().await.unwrap_or(0);
            if sync_err.is_retryable_network() {
                events.emit(SyncEvent::Offline { pending_count });
            } else {
                events.emit(SyncEvent::SyncFailed {
                    message: sync_err.to_string(),
                    pending_count,
                    retry_after_ms: None,
                });
            }
            Ok(SignInOutcome {
                session,
                sync_report: None,
                sync_error: Some(sync_err),
            })
        }
    }
}

/// Revokes the remote session best-effort and clears all local user data and sync cursors.
pub async fn sign_out_and_clear<S: StoragePort, A: AuthPort, K: ClockPort>(
    storage: &S,
    auth: &A,
    clock: &K,
) -> Result<(), AppError> {
    let _ = auth.sign_out(clock.now_ms()).await;
    clear_local_user_data(storage).await
}
