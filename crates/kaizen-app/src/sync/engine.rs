//! Idempotent offline-first sync engine with monotonic cursors, chunked upserts,
//! safe dedup merges, and offline create+delete foreign-key ordering.

use std::collections::{BTreeMap, BTreeSet};

use kaizen_domain::{BlockTemplate, Goal, GoalArea, ModeBlock, SeedRowIds, SyncState, SyncTable};

use crate::error::AppError;
use crate::ports::{RemoteSyncPort, RemoteSyncRecord, StorageOp, StoragePort, SyncRecord};

/// Maximum rows requested per keyset page from the remote store.
pub const PULL_PAGE_SIZE: usize = 1000;
/// Maximum rows sent per upsert chunk to bound request payloads.
pub const UPSERT_BATCH_SIZE: usize = 250;

pub const META_OWNER_USER_ID: &str = "owner_user_id";
pub const META_GUEST_PRISTINE: &str = "guest_pristine";
pub const META_SEED_ROW_IDS: &str = "seed_row_ids";
pub const META_SEED_CREATED_AT: &str = "seed_created_at";
pub const META_LAST_SYNCED_AT: &str = "last_synced_at";

/// Ensures `updated_at` strictly advances past `existing_updated_at` to eliminate same-ms LWW races.
pub fn monotonic_updated_at(now_ms: i64, existing_updated_at: Option<i64>) -> i64 {
    match existing_updated_at {
        Some(prev) => now_ms.max(prev + 1),
        None => now_ms,
    }
}

/// Deterministic zero-dependency serialization for [`SeedRowIds`] stored in `sync_meta`.
pub fn encode_seed_row_ids(ids: &SeedRowIds) -> String {
    let fmt_line = |label: &str, items: &[String]| format!("{label}={}", items.join(","));
    [
        fmt_line("goal_areas", &ids.goal_areas),
        fmt_line("day_modes", &ids.day_modes),
        fmt_line("goals", &ids.goals),
        fmt_line("block_templates", &ids.block_templates),
        fmt_line("mode_blocks", &ids.mode_blocks),
        fmt_line("habits", &ids.habits),
    ]
    .join(";")
}

/// Parses the compact encoding produced by [`encode_seed_row_ids`].
pub fn decode_seed_row_ids(raw: &str) -> Option<SeedRowIds> {
    let mut out = SeedRowIds::default();
    let mut saw_any = false;
    for part in raw.split(';') {
        if part.is_empty() {
            continue;
        }
        let (key, val) = part.split_once('=')?;
        let items: Vec<String> = if val.is_empty() {
            Vec::new()
        } else {
            val.split(',').map(str::to_owned).collect()
        };
        match key {
            "goal_areas" => out.goal_areas = items,
            "day_modes" => out.day_modes = items,
            "goals" => out.goals = items,
            "block_templates" => out.block_templates = items,
            "mode_blocks" => out.mode_blocks = items,
            "habits" => out.habits = items,
            _ => continue,
        }
        saw_any = true;
    }
    saw_any.then_some(out)
}

/// Returns empty cursor map for all 10 synced tables.
pub fn empty_table_cursors() -> BTreeMap<SyncTable, i64> {
    SyncTable::ALL.into_iter().map(|t| (t, 0)).collect()
}

/// Reads per-table monotonic `sync_seq` cursors from `sync_meta`.
pub async fn get_table_cursors<S: StoragePort>(
    storage: &S,
) -> Result<BTreeMap<SyncTable, i64>, AppError> {
    let mut cursors = empty_table_cursors();
    for (k, v) in storage.get_all_sync_meta().await? {
        for table in SyncTable::ALL {
            if k == table.cursor_key()
                && let Ok(parsed) = v.parse::<i64>()
                && parsed > 0
            {
                cursors.insert(table, parsed);
            }
        }
    }
    Ok(cursors)
}

fn build_reset_local_ops() -> Vec<StorageOp> {
    let mut ops = vec![StorageOp::ClearAllTables];
    for table in SyncTable::ALL {
        ops.push(StorageOp::SetSyncMeta {
            key: table.cursor_key(),
            value: "0".to_owned(),
        });
    }
    for key in ["last_pulled_seq", "last_pulled_at", META_LAST_SYNCED_AT] {
        ops.push(StorageOp::SetSyncMeta {
            key: key.to_owned(),
            value: "0".to_owned(),
        });
    }
    ops.push(StorageOp::DeleteSyncMeta {
        key: META_SEED_ROW_IDS.to_owned(),
    });
    ops.push(StorageOp::DeleteSyncMeta {
        key: META_SEED_CREATED_AT.to_owned(),
    });
    ops
}

fn build_wipe_ops(user_id: &str) -> Vec<StorageOp> {
    let mut ops = build_reset_local_ops();
    ops.push(StorageOp::SetSyncMeta {
        key: META_GUEST_PRISTINE.to_owned(),
        value: "0".to_owned(),
    });
    ops.push(StorageOp::SetSyncMeta {
        key: META_OWNER_USER_ID.to_owned(),
        value: user_id.to_owned(),
    });
    ops
}

/// Clears all local tables, cursors, ownership, and seed markers (used on sign-out).
pub async fn clear_local_user_data<S: StoragePort>(storage: &S) -> Result<(), AppError> {
    let mut ops = build_reset_local_ops();
    ops.push(StorageOp::DeleteSyncMeta {
        key: META_OWNER_USER_ID.to_owned(),
    });
    ops.push(StorageOp::DeleteSyncMeta {
        key: META_GUEST_PRISTINE.to_owned(),
    });
    storage.apply_batch(ops).await
}

/// Ensures local ownership matches `user_id`.
///
/// If a different account previously owned this database, wipes all local data
/// first to prevent cross-account leakage. Otherwise claims any unowned rows
/// (`user_id IS NULL`) and marks them `pending`.
pub async fn prepare_local_owner<S: StoragePort>(
    storage: &S,
    user_id: &str,
) -> Result<(), AppError> {
    if let Some(prev) = storage.get_sync_meta(META_OWNER_USER_ID).await?
        && !prev.is_empty()
        && prev != user_id
    {
        return storage.apply_batch(build_wipe_ops(user_id)).await;
    }

    let mut ops = Vec::new();
    for table in SyncTable::ALL {
        for mut rec in storage.list_all_records(table).await? {
            if rec.user_id().is_none() {
                let updated = rec.updated_at();
                rec.set_owner_and_pending(user_id, updated);
                ops.push(StorageOp::UpsertRecord(rec));
            }
        }
    }
    ops.push(StorageOp::SetSyncMeta {
        key: META_GUEST_PRISTINE.to_owned(),
        value: "0".to_owned(),
    });
    ops.push(StorageOp::SetSyncMeta {
        key: META_OWNER_USER_ID.to_owned(),
        value: user_id.to_owned(),
    });
    storage.apply_batch(ops).await
}

/// Removes untouched auto-seeded starter rows (and untouched materialized day rows)
/// before claiming a dirty guest's edits into an existing cloud account.
pub async fn prune_untouched_seed_rows<S: StoragePort>(storage: &S) -> Result<(), AppError> {
    let Some(raw_ids) = storage.get_sync_meta(META_SEED_ROW_IDS).await? else {
        return Ok(());
    };
    let Some(raw_created_at) = storage.get_sync_meta(META_SEED_CREATED_AT).await? else {
        return Ok(());
    };
    let Ok(seed_created_at) = raw_created_at.parse::<i64>() else {
        return Ok(());
    };
    let Some(seed_ids) = decode_seed_row_ids(&raw_ids) else {
        return Ok(());
    };

    let seed_area_set: BTreeSet<&str> = seed_ids.goal_areas.iter().map(String::as_str).collect();
    let seed_mode_set: BTreeSet<&str> = seed_ids.day_modes.iter().map(String::as_str).collect();
    let seed_goal_set: BTreeSet<&str> = seed_ids.goals.iter().map(String::as_str).collect();
    let seed_tpl_set: BTreeSet<&str> = seed_ids
        .block_templates
        .iter()
        .map(String::as_str)
        .collect();
    let seed_mb_set: BTreeSet<&str> = seed_ids.mode_blocks.iter().map(String::as_str).collect();
    let seed_habit_set: BTreeSet<&str> = seed_ids.habits.iter().map(String::as_str).collect();

    let mut ops = Vec::new();
    let mut removed_blocks = BTreeSet::new();
    let mut removed_mbs = BTreeSet::new();
    let mut removed_tpls = BTreeSet::new();
    let mut removed_goals = BTreeSet::new();
    let mut removed_habits = BTreeSet::new();

    // Load tables needed for reference checks.
    let day_blocks = storage.list_all_records(SyncTable::DayBlocks).await?;
    let day_instances = storage.list_all_records(SyncTable::DayInstances).await?;
    let mode_blocks = storage.list_all_records(SyncTable::ModeBlocks).await?;
    let block_templates = storage.list_all_records(SyncTable::BlockTemplates).await?;
    let goals = storage.list_all_records(SyncTable::Goals).await?;
    let habits = storage.list_all_records(SyncTable::Habits).await?;
    let habit_logs = storage.list_all_records(SyncTable::HabitLogs).await?;
    let goal_areas = storage.list_all_records(SyncTable::GoalAreas).await?;
    let day_modes = storage.list_all_records(SyncTable::DayModes).await?;

    // 1. Untouched materialized day_blocks from seeded mode_blocks.
    for rec in &day_blocks {
        if let SyncRecord::DayBlock(b) = rec
            && b.meta.user_id.is_none()
            && b.meta.is_active()
            && b.status == kaizen_domain::BlockStatus::Planned
            && b.actual_minutes == 0
            && b.moved_to_date.is_none()
            && b.friction_tag.is_none()
            && b.friction_note.is_empty()
            && !b.is_overtime
            && b.goal_id.is_none()
            && b.source_mode_block_id
                .as_deref()
                .is_some_and(|id| seed_mb_set.contains(id))
        {
            removed_blocks.insert(b.meta.id.clone());
            ops.push(StorageOp::HardDeleteRecord {
                table: SyncTable::DayBlocks,
                id: b.meta.id.clone(),
            });
        }
    }

    // 2. Empty untouched day_instances whose mode was seeded.
    let mut remaining_block_dates = BTreeSet::new();
    for rec in &day_blocks {
        if let SyncRecord::DayBlock(b) = rec
            && !removed_blocks.contains(&b.meta.id)
        {
            remaining_block_dates.insert(b.date_key.as_str());
        }
    }
    let mut removed_instances = BTreeSet::new();
    for rec in &day_instances {
        if let SyncRecord::DayInstance(di) = rec
            && di.meta.user_id.is_none()
            && di.meta.is_active()
            && di.shutdown_completed_at.is_none()
            && di.reflection_note.is_empty()
            && !remaining_block_dates.contains(di.date_key.as_str())
            && di
                .mode_id
                .as_deref()
                .is_some_and(|id| seed_mode_set.contains(id))
        {
            removed_instances.insert(di.meta.id.clone());
            ops.push(StorageOp::HardDeleteRecord {
                table: SyncTable::DayInstances,
                id: di.meta.id.clone(),
            });
        }
    }

    // 3. Untouched seeded mode_blocks not referenced by remaining day_blocks.
    let referenced_mbs: BTreeSet<&str> = day_blocks
        .iter()
        .filter_map(|r| match r {
            SyncRecord::DayBlock(b) if !removed_blocks.contains(&b.meta.id) => {
                b.source_mode_block_id.as_deref()
            }
            _ => None,
        })
        .collect();
    for rec in &mode_blocks {
        if rec.user_id().is_none()
            && rec.deleted_at().is_none()
            && rec.updated_at() == seed_created_at
            && seed_mb_set.contains(rec.id())
            && !referenced_mbs.contains(rec.id())
        {
            removed_mbs.insert(rec.id().to_owned());
            ops.push(StorageOp::HardDeleteRecord {
                table: SyncTable::ModeBlocks,
                id: rec.id().to_owned(),
            });
        }
    }

    // 4. Untouched seeded block_templates not referenced by remaining mode_blocks.
    let referenced_tpls: BTreeSet<&str> = mode_blocks
        .iter()
        .filter_map(|r| match r {
            SyncRecord::ModeBlock(mb) if !removed_mbs.contains(&mb.meta.id) => {
                mb.template_id.as_deref()
            }
            _ => None,
        })
        .collect();
    for rec in &block_templates {
        if rec.user_id().is_none()
            && rec.deleted_at().is_none()
            && rec.updated_at() == seed_created_at
            && seed_tpl_set.contains(rec.id())
            && !referenced_tpls.contains(rec.id())
        {
            removed_tpls.insert(rec.id().to_owned());
            ops.push(StorageOp::HardDeleteRecord {
                table: SyncTable::BlockTemplates,
                id: rec.id().to_owned(),
            });
        }
    }

    // 5. Untouched seeded habits not referenced by habit_logs.
    let referenced_habits: BTreeSet<&str> = habit_logs
        .iter()
        .filter_map(|r| match r {
            SyncRecord::HabitLog(l) => Some(l.habit_id.as_str()),
            _ => None,
        })
        .collect();
    for rec in &habits {
        if rec.user_id().is_none()
            && rec.deleted_at().is_none()
            && rec.updated_at() == seed_created_at
            && seed_habit_set.contains(rec.id())
            && !referenced_habits.contains(rec.id())
        {
            removed_habits.insert(rec.id().to_owned());
            ops.push(StorageOp::HardDeleteRecord {
                table: SyncTable::Habits,
                id: rec.id().to_owned(),
            });
        }
    }

    // 6. Untouched seeded goals not referenced by remaining blocks or templates.
    let mut referenced_goals = BTreeSet::new();
    for r in &day_blocks {
        if let SyncRecord::DayBlock(b) = r
            && !removed_blocks.contains(&b.meta.id)
            && let Some(g) = b.goal_id.as_deref()
        {
            referenced_goals.insert(g);
        }
    }
    for r in &mode_blocks {
        if let SyncRecord::ModeBlock(mb) = r
            && !removed_mbs.contains(&mb.meta.id)
            && let Some(g) = mb.goal_id.as_deref()
        {
            referenced_goals.insert(g);
        }
    }
    for r in &block_templates {
        if let SyncRecord::BlockTemplate(t) = r
            && !removed_tpls.contains(&t.meta.id)
            && let Some(g) = t.goal_id.as_deref()
        {
            referenced_goals.insert(g);
        }
    }
    for rec in &goals {
        if rec.user_id().is_none()
            && rec.deleted_at().is_none()
            && rec.updated_at() == seed_created_at
            && seed_goal_set.contains(rec.id())
            && !referenced_goals.contains(rec.id())
        {
            removed_goals.insert(rec.id().to_owned());
            ops.push(StorageOp::HardDeleteRecord {
                table: SyncTable::Goals,
                id: rec.id().to_owned(),
            });
        }
    }

    // 7. Untouched seeded goal_areas not referenced by remaining goals or templates.
    let mut referenced_areas = BTreeSet::new();
    for r in &goals {
        if let SyncRecord::Goal(g) = r
            && !removed_goals.contains(&g.meta.id)
        {
            referenced_areas.insert(g.area_id.as_str());
        }
    }
    for r in &block_templates {
        if let SyncRecord::BlockTemplate(t) = r
            && !removed_tpls.contains(&t.meta.id)
        {
            referenced_areas.insert(t.area_id.as_str());
        }
    }
    for rec in &goal_areas {
        if rec.user_id().is_none()
            && rec.deleted_at().is_none()
            && rec.updated_at() == seed_created_at
            && seed_area_set.contains(rec.id())
            && !referenced_areas.contains(rec.id())
        {
            ops.push(StorageOp::HardDeleteRecord {
                table: SyncTable::GoalAreas,
                id: rec.id().to_owned(),
            });
        }
    }

    // 8. Untouched seeded day_modes not referenced by remaining mode_blocks or day_instances.
    let mut referenced_modes = BTreeSet::new();
    for r in &mode_blocks {
        if let SyncRecord::ModeBlock(mb) = r
            && !removed_mbs.contains(&mb.meta.id)
        {
            referenced_modes.insert(mb.mode_id.as_str());
        }
    }
    for r in &day_instances {
        if let SyncRecord::DayInstance(di) = r
            && !removed_instances.contains(&di.meta.id)
            && let Some(m) = di.mode_id.as_deref()
        {
            referenced_modes.insert(m);
        }
    }
    for rec in &day_modes {
        if rec.user_id().is_none()
            && rec.deleted_at().is_none()
            && rec.updated_at() == seed_created_at
            && seed_mode_set.contains(rec.id())
            && !referenced_modes.contains(rec.id())
        {
            ops.push(StorageOp::HardDeleteRecord {
                table: SyncTable::DayModes,
                id: rec.id().to_owned(),
            });
        }
    }

    ops.push(StorageOp::DeleteSyncMeta {
        key: META_SEED_ROW_IDS.to_owned(),
    });
    ops.push(StorageOp::DeleteSyncMeta {
        key: META_SEED_CREATED_AT.to_owned(),
    });

    storage.apply_batch(ops).await
}

/// Pulls all remote rows for `table` strictly after `since_sync_seq`.
///
/// Stops immediately once a page returns fewer than [`PULL_PAGE_SIZE`] rows,
/// avoiding the extra empty round-trip present in Exact v3.1.
pub async fn pull_table_paginated<R: RemoteSyncPort>(
    remote: &R,
    table: SyncTable,
    since_sync_seq: i64,
) -> Result<Vec<RemoteSyncRecord>, AppError> {
    let mut rows = Vec::new();
    let mut cursor = since_sync_seq;
    loop {
        let page = remote.pull(table, cursor, PULL_PAGE_SIZE).await?;
        if page.is_empty() {
            break;
        }
        let page_len = page.len();
        let last_seq = page.last().map_or(cursor, |r| r.sync_seq);
        if last_seq <= cursor {
            return Err(AppError::Sync(format!(
                "pull cursor did not advance for {} (cursor={cursor}, last_seq={last_seq})",
                table.as_str()
            )));
        }
        rows.extend(page);
        cursor = last_seq;
        if page_len < PULL_PAGE_SIZE {
            break;
        }
    }
    Ok(rows)
}

fn natural_key(rec: &SyncRecord) -> Option<String> {
    match rec {
        SyncRecord::DayInstance(di) => Some(di.date_key.clone()),
        SyncRecord::HabitLog(l) => Some(format!("{}\0{}", l.habit_id, l.date_key)),
        SyncRecord::KaizenReview(kr) => Some(kr.week_start_key.clone()),
        _ => None,
    }
}

fn normalized_area_key(name: &str) -> String {
    name.trim().to_ascii_lowercase()
}

fn normalized_template_key(t: &BlockTemplate) -> (String, String, bool, Option<String>) {
    (
        t.title.trim().to_ascii_lowercase(),
        t.area_id.clone(),
        t.is_rest,
        t.goal_id.clone(),
    )
}

/// Applies pulled remote rows for one table using LWW, dedup merges, and natural-key guards.
pub async fn apply_remote_table_rows<S: StoragePort>(
    storage: &S,
    table: SyncTable,
    remote_rows: &[RemoteSyncRecord],
    since_sync_seq: i64,
) -> Result<(usize, i64), AppError> {
    let mut max_seq = since_sync_seq;
    if remote_rows.is_empty() {
        return Ok((0, max_seq));
    }

    // Load live working snapshots so consecutive duplicates in one pull batch merge consistently.
    let mut local_by_id: BTreeMap<String, SyncRecord> = storage
        .list_all_records(table)
        .await?
        .into_iter()
        .map(|r| (r.id().to_owned(), r))
        .collect();

    let mut goals_state: Vec<Goal> = if table == SyncTable::GoalAreas {
        storage
            .list_all_records(SyncTable::Goals)
            .await?
            .into_iter()
            .filter_map(|r| match r {
                SyncRecord::Goal(g) => Some(g),
                _ => None,
            })
            .collect()
    } else {
        Vec::new()
    };

    let mut templates_state: Vec<BlockTemplate> = if table == SyncTable::GoalAreas {
        storage
            .list_all_records(SyncTable::BlockTemplates)
            .await?
            .into_iter()
            .filter_map(|r| match r {
                SyncRecord::BlockTemplate(t) => Some(t),
                _ => None,
            })
            .collect()
    } else {
        Vec::new()
    };

    let mut mode_blocks_state: Vec<ModeBlock> = if table == SyncTable::BlockTemplates {
        storage
            .list_all_records(SyncTable::ModeBlocks)
            .await?
            .into_iter()
            .filter_map(|r| match r {
                SyncRecord::ModeBlock(mb) => Some(mb),
                _ => None,
            })
            .collect()
    } else {
        Vec::new()
    };

    let mut ops = Vec::new();
    let mut pulled = 0usize;

    for remote_item in remote_rows {
        if remote_item.sync_seq > max_seq {
            max_seq = remote_item.sync_seq;
        }
        let remote_rec = &remote_item.record;
        let remote_id = remote_rec.id();
        let remote_updated = remote_rec.updated_at();

        // Client LWW: keep local only when strictly newer.
        if let Some(local) = local_by_id.get(remote_id)
            && local.updated_at() > remote_updated
        {
            continue;
        }

        // 1. goal_areas canonical dedup merge (preserving ALL winning fields and marking children pending).
        if let SyncRecord::GoalArea(remote_area) = remote_rec
            && remote_area.meta.is_active()
        {
            let target_key = normalized_area_key(&remote_area.name);
            let dup_id = local_by_id.values().find_map(|r| match r {
                SyncRecord::GoalArea(a)
                    if a.meta.id != remote_area.meta.id
                        && a.meta.is_active()
                        && normalized_area_key(&a.name) == target_key =>
                {
                    Some(a.meta.id.clone())
                }
                _ => None,
            });

            if let Some(dup_id) = dup_id {
                let dup_area: Option<GoalArea> = match local_by_id.remove(&dup_id) {
                    Some(SyncRecord::GoalArea(a)) => Some(a),
                    _ => None,
                };
                if let Some(mut dup) = dup_area {
                    let was_synced = dup.meta.sync_state == SyncState::Synced;
                    let mut merged = remote_area.clone();
                    if dup.meta.updated_at > remote_area.meta.updated_at {
                        merged.name = dup.name.clone();
                        merged.sort_order = dup.sort_order;
                        merged.meta.updated_at = dup.meta.updated_at;
                        merged.meta.sync_state = SyncState::Pending;
                    } else {
                        merged.meta.sync_state = SyncState::Synced;
                    }

                    // Repoint referencing goals (and refresh denormalized area casing on canonical goals)
                    // and block_templates, marking them pending with bumped updated_at.
                    for goal in &mut goals_state {
                        let needs_repoint = goal.area_id == dup_id;
                        let needs_rename = goal.meta.is_active()
                            && goal.area_id == merged.meta.id
                            && goal.area != merged.name;
                        if needs_repoint || needs_rename {
                            goal.area_id = merged.meta.id.clone();
                            goal.area = merged.name.clone();
                            goal.meta.updated_at = monotonic_updated_at(
                                merged.meta.updated_at,
                                Some(goal.meta.updated_at),
                            );
                            goal.meta.sync_state = SyncState::Pending;
                            ops.push(StorageOp::UpsertRecord(SyncRecord::Goal(goal.clone())));
                        }
                    }
                    for tpl in &mut templates_state {
                        if tpl.area_id == dup_id {
                            tpl.area_id = merged.meta.id.clone();
                            tpl.meta.updated_at = monotonic_updated_at(
                                merged.meta.updated_at,
                                Some(tpl.meta.updated_at),
                            );
                            tpl.meta.sync_state = SyncState::Pending;
                            ops.push(StorageOp::UpsertRecord(SyncRecord::BlockTemplate(
                                tpl.clone(),
                            )));
                        }
                    }

                    if was_synced {
                        // Tombstone duplicates already synced remotely so Pass 2 removes them
                        // after Pass 1 repoints children (prevents resurrection on fresh pull).
                        let ts =
                            monotonic_updated_at(merged.meta.updated_at, Some(dup.meta.updated_at));
                        dup.meta.deleted_at = Some(ts);
                        dup.meta.updated_at = ts;
                        dup.meta.sync_state = SyncState::Pending;
                        let tomb = SyncRecord::GoalArea(dup);
                        ops.push(StorageOp::UpsertRecord(tomb.clone()));
                        local_by_id.insert(dup_id, tomb);
                    } else {
                        ops.push(StorageOp::HardDeleteRecord {
                            table: SyncTable::GoalAreas,
                            id: dup_id,
                        });
                    }
                    let merged_rec = SyncRecord::GoalArea(merged);
                    ops.push(StorageOp::UpsertRecord(merged_rec.clone()));
                    local_by_id.insert(remote_id.to_owned(), merged_rec);
                    pulled += 1;
                    continue;
                }
            }
        }

        // 2. block_templates canonical dedup merge (preserving ALL winning fields and marking children pending).
        if let SyncRecord::BlockTemplate(remote_tpl) = remote_rec
            && remote_tpl.meta.is_active()
        {
            let target_key = normalized_template_key(remote_tpl);
            let dup_id = local_by_id.values().find_map(|r| match r {
                SyncRecord::BlockTemplate(t)
                    if t.meta.id != remote_tpl.meta.id
                        && t.meta.is_active()
                        && normalized_template_key(t) == target_key =>
                {
                    Some(t.meta.id.clone())
                }
                _ => None,
            });

            if let Some(dup_id) = dup_id {
                let dup_tpl: Option<BlockTemplate> = match local_by_id.remove(&dup_id) {
                    Some(SyncRecord::BlockTemplate(t)) => Some(t),
                    _ => None,
                };
                if let Some(mut dup) = dup_tpl {
                    let was_synced = dup.meta.sync_state == SyncState::Synced;
                    let mut merged = remote_tpl.clone();
                    if dup.meta.updated_at > remote_tpl.meta.updated_at {
                        merged.title = dup.title.clone();
                        merged.color = dup.color;
                        merged.sort_order = dup.sort_order;
                        merged.meta.updated_at = dup.meta.updated_at;
                        merged.meta.sync_state = SyncState::Pending;
                    } else {
                        merged.meta.sync_state = SyncState::Synced;
                    }

                    for mb in &mut mode_blocks_state {
                        if mb.template_id.as_deref() == Some(dup_id.as_str()) {
                            mb.template_id = Some(merged.meta.id.clone());
                            mb.title = merged.title.clone();
                            mb.color = merged.color;
                            mb.meta.updated_at = monotonic_updated_at(
                                merged.meta.updated_at,
                                Some(mb.meta.updated_at),
                            );
                            mb.meta.sync_state = SyncState::Pending;
                            ops.push(StorageOp::UpsertRecord(SyncRecord::ModeBlock(mb.clone())));
                        }
                    }

                    if was_synced {
                        let ts =
                            monotonic_updated_at(merged.meta.updated_at, Some(dup.meta.updated_at));
                        dup.meta.deleted_at = Some(ts);
                        dup.meta.updated_at = ts;
                        dup.meta.sync_state = SyncState::Pending;
                        let tomb = SyncRecord::BlockTemplate(dup);
                        ops.push(StorageOp::UpsertRecord(tomb.clone()));
                        local_by_id.insert(dup_id, tomb);
                    } else {
                        ops.push(StorageOp::HardDeleteRecord {
                            table: SyncTable::BlockTemplates,
                            id: dup_id,
                        });
                    }
                    let merged_rec = SyncRecord::BlockTemplate(merged);
                    ops.push(StorageOp::UpsertRecord(merged_rec.clone()));
                    local_by_id.insert(remote_id.to_owned(), merged_rec);
                    pulled += 1;
                    continue;
                }
            }
        }

        // 3. Natural-key collision guard for day_instances, habit_logs, and kaizen_reviews.
        if table.has_natural_key()
            && let Some(nk) = natural_key(remote_rec)
        {
            let colliding_id = local_by_id
                .values()
                .find(|r| r.id() != remote_id && natural_key(r).as_deref() == Some(nk.as_str()))
                .map(|r| r.id().to_owned());

            if let Some(old_id) = colliding_id
                && let Some(mut local_nk) = local_by_id.remove(&old_id)
            {
                if local_nk.updated_at() > remote_updated {
                    // Re-key newer local row to the canonical remote UUID and keep it pending.
                    ops.push(StorageOp::HardDeleteRecord { table, id: old_id });
                    if local_by_id.remove(remote_id).is_some() {
                        ops.push(StorageOp::HardDeleteRecord {
                            table,
                            id: remote_id.to_owned(),
                        });
                    }
                    let meta = local_nk.meta_mut();
                    meta.id = remote_id.to_owned();
                    meta.sync_state = SyncState::Pending;
                    ops.push(StorageOp::UpsertRecord(local_nk.clone()));
                    local_by_id.insert(remote_id.to_owned(), local_nk);
                    pulled += 1;
                    continue;
                }
                ops.push(StorageOp::HardDeleteRecord { table, id: old_id });
            }
        }

        let mut incoming = remote_rec.clone();
        incoming.set_synced();
        ops.push(StorageOp::UpsertRecord(incoming.clone()));
        local_by_id.insert(remote_id.to_owned(), incoming);
        pulled += 1;
    }

    if max_seq > since_sync_seq {
        ops.push(StorageOp::SetSyncMetaMaxInt {
            key: table.cursor_key(),
            value: max_seq,
        });
    }

    if !ops.is_empty() {
        storage.apply_batch(ops).await?;
    }

    Ok((pulled, max_seq))
}

async fn push_table_batch<S: StoragePort, R: RemoteSyncPort>(
    storage: &S,
    remote: &R,
    user_id: &str,
    table: SyncTable,
    rows: &[SyncRecord],
) -> Result<usize, AppError> {
    if rows.is_empty() {
        return Ok(0);
    }
    let mut pushed = 0usize;
    for chunk in rows.chunks(UPSERT_BATCH_SIZE) {
        let remote_batch: Vec<RemoteSyncRecord> = chunk
            .iter()
            .cloned()
            .map(|mut rec| {
                rec.meta_mut().user_id = Some(user_id.to_owned());
                RemoteSyncRecord {
                    sync_seq: 0,
                    record: rec,
                }
            })
            .collect();
        remote.upsert(table, remote_batch).await?;

        let mark_ops: Vec<StorageOp> = chunk
            .iter()
            .map(|rec| StorageOp::MarkSyncedIfUnchanged {
                table,
                id: rec.id().to_owned(),
                expected_updated_at: rec.updated_at(),
            })
            .collect();
        storage.apply_batch(mark_ops).await?;
        pushed += chunk.len();
    }
    Ok(pushed)
}

async fn collect_parent_tombstone_tables(table: SyncTable, out: &mut Vec<SyncTable>) {
    let mut stack = vec![table];
    let mut visited = BTreeSet::new();
    while let Some(cur) = stack.pop() {
        for &parent in cur.parent_tables() {
            if visited.insert(parent) {
                stack.push(parent);
            }
        }
    }
    for candidate in SyncTable::ALL {
        if visited.contains(&candidate) && !out.contains(&candidate) {
            out.push(candidate);
        }
    }
}

/// Executes a 2-pass FK-safe push of all local `pending` records.
///
/// - Pass 1: active rows (`deleted_at IS NULL`) in forward FK order.
/// - Pass 2: tombstones (`deleted_at IS NOT NULL`) in reverse FK order.
///   If a child tombstone hits a missing-parent FK violation (offline create+delete
///   of both parent and child before first sync), pending parent tombstones are
///   inserted in forward FK order first (safe on Postgres `INSERT` because guard
///   triggers fire only on `UPDATE`/`DELETE`), then the child batch is retried once.
pub async fn push_pending_changes<S: StoragePort, R: RemoteSyncPort>(
    storage: &S,
    remote: &R,
    user_id: &str,
) -> Result<usize, AppError> {
    let mut pushed = 0usize;

    // Pass 1: active pending rows forward.
    for table in SyncTable::ALL {
        let mut rows = storage.list_pending_records(table, Some(false)).await?;
        rows.sort_by_key(SyncRecord::updated_at);
        pushed += push_table_batch(storage, remote, user_id, table, &rows).await?;
    }

    // Pass 2: pending tombstones reverse.
    for table in SyncTable::ALL_REVERSE {
        let mut rows = storage.list_pending_records(table, Some(true)).await?;
        rows.sort_by_key(SyncRecord::updated_at);
        if rows.is_empty() {
            continue;
        }
        match push_table_batch(storage, remote, user_id, table, &rows).await {
            Ok(n) => pushed += n,
            Err(AppError::ForeignKeyViolation { .. }) => {
                let mut parent_tables = Vec::new();
                collect_parent_tombstone_tables(table, &mut parent_tables).await;
                for parent in parent_tables {
                    let mut parent_tombstones =
                        storage.list_pending_records(parent, Some(true)).await?;
                    parent_tombstones.sort_by_key(SyncRecord::updated_at);
                    pushed +=
                        push_table_batch(storage, remote, user_id, parent, &parent_tombstones)
                            .await?;
                }
                let mut remaining = storage.list_pending_records(table, Some(true)).await?;
                remaining.sort_by_key(SyncRecord::updated_at);
                pushed += push_table_batch(storage, remote, user_id, table, &remaining).await?;
            }
            Err(err) => return Err(err),
        }
    }

    Ok(pushed)
}

async fn pull_remote_changes<S: StoragePort, R: RemoteSyncPort>(
    storage: &S,
    remote: &R,
    since_by_table: &BTreeMap<SyncTable, i64>,
) -> Result<(usize, BTreeMap<SyncTable, i64>), AppError> {
    let mut total_pulled = 0usize;
    let mut cursors = empty_table_cursors();
    for table in SyncTable::ALL {
        let since = since_by_table.get(&table).copied().unwrap_or(0);
        let rows = pull_table_paginated(remote, table, since).await?;
        let (pulled, max_seq) = apply_remote_table_rows(storage, table, &rows, since).await?;
        total_pulled += pulled;
        cursors.insert(table, max_seq);
    }
    Ok((total_pulled, cursors))
}

async fn persist_cursors<S: StoragePort>(
    storage: &S,
    cursors: &BTreeMap<SyncTable, i64>,
) -> Result<(), AppError> {
    let ops: Vec<StorageOp> = SyncTable::ALL
        .into_iter()
        .map(|table| StorageOp::SetSyncMetaMaxInt {
            key: table.cursor_key(),
            value: cursors.get(&table).copied().unwrap_or(0),
        })
        .collect();
    storage.apply_batch(ops).await
}

/// Runs one full idempotent offline-first sync cycle (no storage lock held across network calls).
pub async fn sync_with_cloud<S: StoragePort, R: RemoteSyncPort>(
    storage: &S,
    remote: &R,
    user_id: &str,
    now_ms: i64,
) -> Result<crate::ports::SyncReport, AppError> {
    let prev_owner = storage
        .get_sync_meta(META_OWNER_USER_ID)
        .await?
        .filter(|s| !s.is_empty());
    let guest_pristine = storage.get_sync_meta(META_GUEST_PRISTINE).await?;

    if prev_owner.is_none() {
        let mut prefetched: BTreeMap<SyncTable, Vec<RemoteSyncRecord>> = BTreeMap::new();
        let mut prefetched_cursors = empty_table_cursors();
        let mut has_remote_data = false;

        for table in SyncTable::ALL {
            let rows = pull_table_paginated(remote, table, 0).await?;
            let max_seq = rows.iter().map(|r| r.sync_seq).max().unwrap_or(0);
            if !rows.is_empty() {
                has_remote_data = true;
            }
            prefetched_cursors.insert(table, max_seq);
            prefetched.insert(table, rows);
        }

        if guest_pristine.as_deref() == Some("1") && has_remote_data {
            storage.apply_batch(build_wipe_ops(user_id)).await?;
            let mut pulled = 0usize;
            for table in SyncTable::ALL {
                let rows = prefetched.get(&table).map(Vec::as_slice).unwrap_or(&[]);
                let (n, _) = apply_remote_table_rows(storage, table, rows, 0).await?;
                pulled += n;
            }
            persist_cursors(storage, &prefetched_cursors).await?;
            storage
                .apply_batch(vec![StorageOp::SetSyncMeta {
                    key: META_LAST_SYNCED_AT.to_owned(),
                    value: now_ms.to_string(),
                }])
                .await?;
            let pending_remaining = storage.count_pending_changes().await?;
            return Ok(crate::ports::SyncReport {
                pushed: 0,
                pulled,
                pending_remaining,
                last_synced_at: now_ms,
            });
        }

        if has_remote_data {
            prune_untouched_seed_rows(storage).await?;
            prepare_local_owner(storage, user_id).await?;
            let mut pulled = 0usize;
            for table in SyncTable::ALL {
                let rows = prefetched.get(&table).map(Vec::as_slice).unwrap_or(&[]);
                let (n, _) = apply_remote_table_rows(storage, table, rows, 0).await?;
                pulled += n;
            }
            persist_cursors(storage, &prefetched_cursors).await?;
            let pushed = push_pending_changes(storage, remote, user_id).await?;
            if pushed > 0 {
                let (post_pulled, post_cursors) =
                    pull_remote_changes(storage, remote, &prefetched_cursors).await?;
                persist_cursors(storage, &post_cursors).await?;
                pulled += post_pulled;
            }
            storage
                .apply_batch(vec![StorageOp::SetSyncMeta {
                    key: META_LAST_SYNCED_AT.to_owned(),
                    value: now_ms.to_string(),
                }])
                .await?;
            let pending_remaining = storage.count_pending_changes().await?;
            return Ok(crate::ports::SyncReport {
                pushed,
                pulled,
                pending_remaining,
                last_synced_at: now_ms,
            });
        }

        prepare_local_owner(storage, user_id).await?;
        let pushed = push_pending_changes(storage, remote, user_id).await?;
        let mut pulled = 0usize;
        let mut cursors = empty_table_cursors();
        if pushed > 0 {
            let (post_pulled, post_cursors) =
                pull_remote_changes(storage, remote, &cursors).await?;
            pulled = post_pulled;
            cursors = post_cursors;
        }
        persist_cursors(storage, &cursors).await?;
        storage
            .apply_batch(vec![StorageOp::SetSyncMeta {
                key: META_LAST_SYNCED_AT.to_owned(),
                value: now_ms.to_string(),
            }])
            .await?;
        let pending_remaining = storage.count_pending_changes().await?;
        return Ok(crate::ports::SyncReport {
            pushed,
            pulled,
            pending_remaining,
            last_synced_at: now_ms,
        });
    }

    prepare_local_owner(storage, user_id).await?;
    let cursors = get_table_cursors(storage).await?;

    let (mut pulled, pre_cursors) = pull_remote_changes(storage, remote, &cursors).await?;
    persist_cursors(storage, &pre_cursors).await?;
    let pushed = push_pending_changes(storage, remote, user_id).await?;
    if pushed > 0 {
        let (post_pulled, post_cursors) =
            pull_remote_changes(storage, remote, &pre_cursors).await?;
        persist_cursors(storage, &post_cursors).await?;
        pulled += post_pulled;
    }

    storage
        .apply_batch(vec![StorageOp::SetSyncMeta {
            key: META_LAST_SYNCED_AT.to_owned(),
            value: now_ms.to_string(),
        }])
        .await?;
    let pending_remaining = storage.count_pending_changes().await?;

    Ok(crate::ports::SyncReport {
        pushed,
        pulled,
        pending_remaining,
        last_synced_at: now_ms,
    })
}
