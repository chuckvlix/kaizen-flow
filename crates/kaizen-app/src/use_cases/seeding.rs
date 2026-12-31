//! Starter seeding use cases for guest and authenticated onboarding.

use kaizen_domain::{SyncTable, build_default_goal_areas, build_starter_seed};

use crate::error::AppError;
use crate::ports::{ClockPort, IdGeneratorPort, StorageOp, StoragePort, SyncRecord};
use crate::sync::{
    META_GUEST_PRISTINE, META_OWNER_USER_ID, META_SEED_CREATED_AT, META_SEED_ROW_IDS,
    encode_seed_row_ids,
};
use crate::use_cases::current_owner;

fn starter_seed_ops(
    now_ms: i64,
    ids: &impl IdGeneratorPort,
    user_id: Option<String>,
    owner_meta: Option<String>,
    pristine: bool,
) -> Vec<StorageOp> {
    let mut next_id = || ids.next_id();
    let seed = build_starter_seed(now_ms, &mut next_id, user_id);
    let mut ops = Vec::new();
    for a in seed.goal_areas {
        ops.push(StorageOp::UpsertRecord(SyncRecord::GoalArea(a)));
    }
    for m in seed.day_modes {
        ops.push(StorageOp::UpsertRecord(SyncRecord::DayMode(m)));
    }
    for g in seed.goals {
        ops.push(StorageOp::UpsertRecord(SyncRecord::Goal(g)));
    }
    for t in seed.block_templates {
        ops.push(StorageOp::UpsertRecord(SyncRecord::BlockTemplate(t)));
    }
    for mb in seed.mode_blocks {
        ops.push(StorageOp::UpsertRecord(SyncRecord::ModeBlock(mb)));
    }
    for h in seed.habits {
        ops.push(StorageOp::UpsertRecord(SyncRecord::Habit(h)));
    }
    ops.push(StorageOp::SetSyncMeta {
        key: META_SEED_CREATED_AT.to_owned(),
        value: now_ms.to_string(),
    });
    ops.push(StorageOp::SetSyncMeta {
        key: META_SEED_ROW_IDS.to_owned(),
        value: encode_seed_row_ids(&seed.seed_ids),
    });
    ops.push(StorageOp::SetSyncMeta {
        key: META_GUEST_PRISTINE.to_owned(),
        value: if pristine { "1" } else { "0" }.to_owned(),
    });
    if let Some(owner) = owner_meta {
        ops.push(StorageOp::SetSyncMeta {
            key: META_OWNER_USER_ID.to_owned(),
            value: owner,
        });
    }
    ops
}

/// Seeds unowned starter rows for a fresh guest session.
pub async fn ensure_seeded<S: StoragePort, K: ClockPort, I: IdGeneratorPort>(
    storage: &S,
    clock: &K,
    ids: &I,
) -> Result<bool, AppError> {
    if current_owner(storage).await?.is_some() {
        return Ok(false);
    }
    let mode_count = storage.list_all_records(SyncTable::DayModes).await?.len();
    if mode_count > 0 {
        return Ok(false);
    }
    let ops = starter_seed_ops(clock.now_ms(), ids, None, None, true);
    storage.apply_batch(ops).await?;
    Ok(true)
}

/// Seeds starter rows for an authenticated user (or backfills default goal areas if modes exist).
///
/// Counts all rows including tombstones so soft-deleting all areas never resurrects starter seeds.
pub async fn ensure_user_seeded<S: StoragePort, K: ClockPort, I: IdGeneratorPort>(
    storage: &S,
    clock: &K,
    ids: &I,
    user_id: &str,
    mark_fallback_pristine: bool,
) -> Result<bool, AppError> {
    let mode_count = storage.list_all_records(SyncTable::DayModes).await?.len();
    let area_count = storage.list_all_records(SyncTable::GoalAreas).await?.len();

    if mode_count == 0 && area_count == 0 {
        let now_ms = clock.now_ms();
        let ops = if mark_fallback_pristine {
            starter_seed_ops(now_ms, ids, None, None, true)
        } else {
            starter_seed_ops(
                now_ms,
                ids,
                Some(user_id.to_owned()),
                Some(user_id.to_owned()),
                false,
            )
        };
        storage.apply_batch(ops).await?;
        return Ok(true);
    }

    if mode_count > 0 && area_count == 0 {
        let now_ms = clock.now_ms();
        let effective_uid = if mark_fallback_pristine {
            None
        } else {
            Some(user_id.to_owned())
        };
        let mut next_id = || ids.next_id();
        let areas = build_default_goal_areas(now_ms, &mut next_id, effective_uid);
        let ops: Vec<StorageOp> = areas
            .into_iter()
            .map(|a| StorageOp::UpsertRecord(SyncRecord::GoalArea(a)))
            .collect();
        storage.apply_batch(ops).await?;
        return Ok(true);
    }

    Ok(false)
}
