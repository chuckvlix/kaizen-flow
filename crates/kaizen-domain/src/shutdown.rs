//! Soft-shutdown evaluation and overtime confirmation guards.

use crate::types::{BlockCategory, BlockStatus, DayBlock, DayInstance};

/// Returns `true` for productive block categories (everything except [`BlockCategory::Rest`]).
pub const fn is_productive_category(category: BlockCategory) -> bool {
    !matches!(category, BlockCategory::Rest)
}

/// Evaluation result for a day's soft shutdown boundary.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShutdownEvaluation {
    pub is_closed: bool,
    pub is_shutdown_active: bool,
    pub pending_productive_blocks: Vec<DayBlock>,
}

/// Evaluates whether the soft shutdown prompt is active and lists pending productive blocks.
pub fn evaluate_shutdown_state(
    instance: &DayInstance,
    blocks: &[DayBlock],
    current_minute: i32,
) -> ShutdownEvaluation {
    let is_closed = instance.shutdown_completed_at.is_some();
    let is_shutdown_active = !is_closed && current_minute >= instance.shutdown_minute;

    let mut pending_productive_blocks: Vec<DayBlock> = blocks
        .iter()
        .filter(|b| {
            b.meta.is_active()
                && b.date_key == instance.date_key
                && b.status == BlockStatus::Planned
                && is_productive_category(b.category)
        })
        .cloned()
        .collect();
    pending_productive_blocks.sort_by(|a, b| {
        (a.start_minute, a.meta.id.as_str()).cmp(&(b.start_minute, b.meta.id.as_str()))
    });

    ShutdownEvaluation {
        is_closed,
        is_shutdown_active,
        pending_productive_blocks,
    }
}

/// Returns `true` when logging a block of `category` requires explicit overtime confirmation.
pub fn requires_overtime_confirmation(
    instance: &DayInstance,
    current_minute: i32,
    category: BlockCategory,
) -> bool {
    if !is_productive_category(category) {
        return false;
    }
    instance.shutdown_completed_at.is_some() || current_minute >= instance.shutdown_minute
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{BlockColor, SyncMetadata};

    #[test]
    fn shutdown_excludes_rest_and_detects_overtime() {
        let mut instance = DayInstance {
            meta: SyncMetadata::new_pending("d1".to_owned(), None, 100),
            date_key: "2026-12-28".to_owned(),
            mode_id: Some("m1".to_owned()),
            shutdown_minute: 1140,
            shutdown_completed_at: None,
            reflection_note: String::new(),
        };
        let make_block = |id: &str, start: i32, cat: BlockCategory| DayBlock {
            meta: SyncMetadata::new_pending(id.to_owned(), None, 100),
            date_key: "2026-12-28".to_owned(),
            source_mode_block_id: None,
            goal_id: None,
            title: id.to_owned(),
            category: cat,
            color: BlockColor::Default,
            start_minute: start,
            end_minute: start + 60,
            status: BlockStatus::Planned,
            actual_minutes: 0,
            moved_to_date: None,
            is_overtime: false,
            friction_tag: None,
            friction_note: String::new(),
        };
        let blocks = vec![
            make_block("late", 1020, BlockCategory::Study),
            make_block("rest", 1140, BlockCategory::Rest),
            make_block("early", 540, BlockCategory::DeepWork),
        ];

        let before = evaluate_shutdown_state(&instance, &blocks, 1139);
        assert!(!before.is_shutdown_active);
        assert!(!requires_overtime_confirmation(
            &instance,
            1139,
            BlockCategory::DeepWork
        ));

        let at = evaluate_shutdown_state(&instance, &blocks, 1140);
        assert!(at.is_shutdown_active);
        let ids: Vec<&str> = at
            .pending_productive_blocks
            .iter()
            .map(|b| b.meta.id.as_str())
            .collect();
        assert_eq!(ids, vec!["early", "late"]);
        assert!(requires_overtime_confirmation(
            &instance,
            1140,
            BlockCategory::DeepWork
        ));
        assert!(!requires_overtime_confirmation(
            &instance,
            1140,
            BlockCategory::Rest
        ));

        instance.shutdown_completed_at = Some(999);
        let closed = evaluate_shutdown_state(&instance, &blocks, 1200);
        assert!(closed.is_closed);
        assert!(!closed.is_shutdown_active);
        assert!(requires_overtime_confirmation(
            &instance,
            600,
            BlockCategory::Study
        ));
    }
}
