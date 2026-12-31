//! Starter seed builders matching Exact v3.1 default routine and SMART goals.

use crate::dates::{add_days, format_date_key_from_epoch_ms};
use crate::types::{
    BlockCategory, BlockColor, BlockTemplate, DEFAULT_GOAL_AREA_NAMES, DayMode, Goal, GoalArea,
    GoalTargetUnit, Habit, ModeBlock, SyncMetadata,
};

/// Identifiers of auto-seeded starter rows so untouched guest seeds can be pruned on first login.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SeedRowIds {
    pub goal_areas: Vec<String>,
    pub day_modes: Vec<String>,
    pub goals: Vec<String>,
    pub block_templates: Vec<String>,
    pub mode_blocks: Vec<String>,
    pub habits: Vec<String>,
}

/// Complete starter dataset created for a new local or authenticated account.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StarterSeed {
    pub goal_areas: Vec<GoalArea>,
    pub day_modes: Vec<DayMode>,
    pub goals: Vec<Goal>,
    pub block_templates: Vec<BlockTemplate>,
    pub mode_blocks: Vec<ModeBlock>,
    pub habits: Vec<Habit>,
    pub seed_ids: SeedRowIds,
}

/// Builds the 4 default goal areas (`Work`, `Study`, `Exercise`, `Personal`).
pub fn build_default_goal_areas(
    now_ms: i64,
    next_id: &mut impl FnMut() -> String,
    user_id: Option<String>,
) -> Vec<GoalArea> {
    DEFAULT_GOAL_AREA_NAMES
        .iter()
        .enumerate()
        .map(|(idx, &name)| GoalArea {
            meta: SyncMetadata::new_pending(next_id(), user_id.clone(), now_ms),
            name: name.to_owned(),
            sort_order: idx as i32,
        })
        .collect()
}

/// Builds the full starter seed with exact v3.1 defaults (4 areas, 2 modes, 7 templates, 7 mode blocks, 3 goals, 3 habits).
pub fn build_starter_seed(
    now_ms: i64,
    next_id: &mut impl FnMut() -> String,
    user_id: Option<String>,
) -> StarterSeed {
    let goal_areas = build_default_goal_areas(now_ms, next_id, user_id.clone());
    let work_area_id = goal_areas[0].meta.id.clone();
    let study_area_id = goal_areas[1].meta.id.clone();
    let exercise_area_id = goal_areas[2].meta.id.clone();
    let personal_area_id = goal_areas[3].meta.id.clone();

    let workday = DayMode {
        meta: SyncMetadata::new_pending(next_id(), user_id.clone(), now_ms),
        name: "Workday".to_owned(),
        shutdown_minute: 1140,
        weekdays: vec![1, 2, 3, 4, 5],
        is_default: true,
        sort_order: 0,
    };
    let weekend = DayMode {
        meta: SyncMetadata::new_pending(next_id(), user_id.clone(), now_ms),
        name: "Weekend".to_owned(),
        shutdown_minute: 1080,
        weekdays: vec![0, 6],
        is_default: false,
        sort_order: 1,
    };

    let make_template =
        |title: &str,
         area_id: &str,
         is_rest: bool,
         color: BlockColor,
         sort_order: i32,
         next_id: &mut dyn FnMut() -> String| BlockTemplate {
            meta: SyncMetadata::new_pending(next_id(), user_id.clone(), now_ms),
            title: title.to_owned(),
            area_id: area_id.to_owned(),
            is_rest,
            goal_id: None,
            color,
            sort_order,
        };

    let tpl_deep_work = make_template(
        "Deep Work",
        &work_area_id,
        false,
        BlockColor::Obsidian,
        0,
        next_id,
    );
    let tpl_exercise = make_template(
        "Exercise",
        &exercise_area_id,
        false,
        BlockColor::Slate,
        1,
        next_id,
    );
    let tpl_learning = make_template(
        "Learning",
        &study_area_id,
        false,
        BlockColor::Steel,
        2,
        next_id,
    );
    let tpl_wind_down = make_template(
        "Evening Wind-down",
        &personal_area_id,
        true,
        BlockColor::Default,
        3,
        next_id,
    );
    let tpl_light_exercise = make_template(
        "Light Exercise",
        &exercise_area_id,
        false,
        BlockColor::Slate,
        4,
        next_id,
    );
    let tpl_reading = make_template(
        "Reading & Study",
        &study_area_id,
        false,
        BlockColor::Steel,
        5,
        next_id,
    );
    let tpl_recovery = make_template(
        "Weekly Recovery",
        &personal_area_id,
        true,
        BlockColor::Default,
        6,
        next_id,
    );

    let make_mb = |mode: &DayMode,
                   tpl: &BlockTemplate,
                   category: BlockCategory,
                   start: i32,
                   end: i32,
                   sort_order: i32,
                   next_id: &mut dyn FnMut() -> String| ModeBlock {
        meta: SyncMetadata::new_pending(next_id(), user_id.clone(), now_ms),
        mode_id: mode.meta.id.clone(),
        template_id: Some(tpl.meta.id.clone()),
        title: tpl.title.clone(),
        category,
        color: tpl.color,
        start_minute: start,
        end_minute: end,
        goal_id: None,
        sort_order,
    };

    let mode_blocks = vec![
        make_mb(
            &workday,
            &tpl_deep_work,
            BlockCategory::DeepWork,
            510,
            630,
            0,
            next_id,
        ),
        make_mb(
            &workday,
            &tpl_exercise,
            BlockCategory::Exercise,
            750,
            810,
            1,
            next_id,
        ),
        make_mb(
            &workday,
            &tpl_learning,
            BlockCategory::Study,
            960,
            1020,
            2,
            next_id,
        ),
        make_mb(
            &workday,
            &tpl_wind_down,
            BlockCategory::Rest,
            1140,
            1200,
            3,
            next_id,
        ),
        make_mb(
            &weekend,
            &tpl_light_exercise,
            BlockCategory::Exercise,
            600,
            660,
            0,
            next_id,
        ),
        make_mb(
            &weekend,
            &tpl_reading,
            BlockCategory::Study,
            690,
            750,
            1,
            next_id,
        ),
        make_mb(
            &weekend,
            &tpl_recovery,
            BlockCategory::Rest,
            1080,
            1140,
            2,
            next_id,
        ),
    ];

    let base_date = format_date_key_from_epoch_ms(now_ms);
    let target_14d = add_days(&base_date, 14).ok();
    let target_30d = add_days(&base_date, 30).ok();

    let goals = vec![
        Goal {
            meta: SyncMetadata::new_pending(next_id(), user_id.clone(), now_ms),
            title: "Ship Core Product MVP".to_owned(),
            area_id: work_area_id,
            area: "Work".to_owned(),
            target_unit: GoalTargetUnit::Minutes,
            weekly_target: 480,
            target_date: target_14d,
            completed_at: None,
            sort_order: 0,
            archived: false,
        },
        Goal {
            meta: SyncMetadata::new_pending(next_id(), user_id.clone(), now_ms),
            title: "Learn Systems Design".to_owned(),
            area_id: study_area_id,
            area: "Study".to_owned(),
            target_unit: GoalTargetUnit::Minutes,
            weekly_target: 240,
            target_date: target_30d,
            completed_at: None,
            sort_order: 1,
            archived: false,
        },
        Goal {
            meta: SyncMetadata::new_pending(next_id(), user_id.clone(), now_ms),
            title: "Strength & Conditioning".to_owned(),
            area_id: exercise_area_id,
            area: "Exercise".to_owned(),
            target_unit: GoalTargetUnit::Sessions,
            weekly_target: 4,
            target_date: None,
            completed_at: None,
            sort_order: 2,
            archived: false,
        },
    ];

    let habits = vec![
        Habit {
            meta: SyncMetadata::new_pending(next_id(), user_id.clone(), now_ms),
            title: "Hydration (2L)".to_owned(),
            weekly_target_days: 6,
            sort_order: 0,
            archived: false,
        },
        Habit {
            meta: SyncMetadata::new_pending(next_id(), user_id.clone(), now_ms),
            title: "10-min Mobility".to_owned(),
            weekly_target_days: 5,
            sort_order: 1,
            archived: false,
        },
        Habit {
            meta: SyncMetadata::new_pending(next_id(), user_id, now_ms),
            title: "Screen-free Wind-down".to_owned(),
            weekly_target_days: 5,
            sort_order: 2,
            archived: false,
        },
    ];

    let block_templates = vec![
        tpl_deep_work,
        tpl_exercise,
        tpl_learning,
        tpl_wind_down,
        tpl_light_exercise,
        tpl_reading,
        tpl_recovery,
    ];
    let day_modes = vec![workday, weekend];

    let seed_ids = SeedRowIds {
        goal_areas: goal_areas.iter().map(|r| r.meta.id.clone()).collect(),
        day_modes: day_modes.iter().map(|r| r.meta.id.clone()).collect(),
        goals: goals.iter().map(|r| r.meta.id.clone()).collect(),
        block_templates: block_templates.iter().map(|r| r.meta.id.clone()).collect(),
        mode_blocks: mode_blocks.iter().map(|r| r.meta.id.clone()).collect(),
        habits: habits.iter().map(|r| r.meta.id.clone()).collect(),
    };

    StarterSeed {
        goal_areas,
        day_modes,
        goals,
        block_templates,
        mode_blocks,
        habits,
        seed_ids,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn starter_seed_matches_v31_counts_and_invariants() {
        let mut seq = 0u32;
        let mut next_id = || {
            seq += 1;
            format!("seed-{seq}")
        };
        let seed = build_starter_seed(1_798_502_400_000, &mut next_id, Some("u1".to_owned()));
        assert_eq!(seed.goal_areas.len(), 4);
        assert_eq!(seed.day_modes.len(), 2);
        assert_eq!(seed.block_templates.len(), 7);
        assert_eq!(seed.mode_blocks.len(), 7);
        assert_eq!(seed.goals.len(), 3);
        assert_eq!(seed.habits.len(), 3);

        assert!(seed.day_modes[0].is_default);
        assert!(!seed.day_modes[1].is_default);
        assert!(seed.block_templates.iter().all(|t| t.goal_id.is_none()));
        assert!(seed.mode_blocks.iter().all(|b| b.goal_id.is_none()));
        assert!(seed.goals[0].target_date.is_some());
        assert!(seed.goals[1].target_date.is_some());
        assert!(seed.goals[2].target_date.is_none());
    }
}
