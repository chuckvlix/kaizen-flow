//! Target-agnostic JSON controller orchestrating use cases, views, and `SyncRunner`.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use kaizen_app::AppError;
use kaizen_app::ports::{
    AuthPort, ClockPort, IdGeneratorPort, RemoteSyncPort, StoragePort, SyncEventSink, SyncRecord,
};
use kaizen_app::sync::{SyncPolicy, SyncRunner};
use kaizen_app::use_cases::account::{
    Credentials, get_account_status, sign_in_and_sync, sign_out_and_clear,
};
use kaizen_app::use_cases::goals::{
    GoalInput, archive_goal, create_goal, create_goal_area, delete_goal, delete_goal_area,
    get_goal_lifetime_efforts, list_goal_areas, list_goals, reorder_goals, set_goal_completed,
    update_goal, update_goal_area,
};
use kaizen_app::use_cases::kaizen::{
    get_kaizen_range_trend, get_kaizen_review, get_weekly_overview, save_kaizen_review,
};
use kaizen_app::use_cases::modes::{
    AddModeBlockInput, BlockTemplateInput, DayModeInput, UpdateModeBlockInput, add_mode_block,
    archive_habit, create_block_template, create_day_mode, create_habit, delete_block_template,
    delete_day_mode, delete_mode_block, list_block_templates, list_day_modes, list_habits,
    list_mode_blocks, reorder_habits, update_block_template, update_day_mode, update_habit,
    update_mode_block, update_mode_block_time,
};
use kaizen_app::use_cases::today::{
    AddAdHocBlockInput, MoveBlockInput, RescheduleBlockInput, UpdateBlockStatusInput,
    add_ad_hoc_block, complete_day_shutdown, get_or_create_day_schedule, move_block_to_date,
    reschedule_block_time, switch_day_mode, toggle_habit_log, update_block_status,
};
use kaizen_domain::{
    BlockCategory, BlockColor, BlockStatus, GoalTargetUnit, SyncTable, TimeRangeBlock, add_days,
    compute_non_overlapping_move, compute_non_overlapping_resize_end,
    compute_non_overlapping_resize_start, compute_weekly_goal_progress,
    compute_weekly_habit_progress, evaluate_shutdown_state, get_iso_week_dates, get_iso_week_start,
    local_clock_info,
};

use crate::dto::{
    AccountStatusDto, AddAdHocBlockReq, AddModeBlockReq, BlockTemplateDto, BlockTemplateReq,
    DayBlockDto, DayInstanceDto, DayModeDto, DayModeReq, DragCalcReq, GoalAreaDto, GoalDto,
    GoalReq, GoalWithProgressDto, GoalsViewDto, HabitDto, HabitLogDto, HabitProgressDto, HabitReq,
    KaizenGoalProgressDto, KaizenReviewDto, KaizenViewDto, ModeBlockDto, ModesViewDto,
    MoveBlockReq, MutationResultDto, RescheduleBlockReq, SaveReviewReq, SignInReq, SignInResultDto,
    SyncCycleDto, SyncDirectiveDto, TimeRangeResultDto, TodayViewDto, UpdateBlockStatusReq,
    UpdateModeBlockReq, parse_friction_opt, sync_status_str,
};

fn category_default_area(category: BlockCategory) -> &'static str {
    match category {
        BlockCategory::DeepWork => "Work",
        BlockCategory::Study => "Study",
        BlockCategory::Exercise => "Exercise",
        BlockCategory::Rest => "Personal",
        BlockCategory::Custom => "Custom",
    }
}

/// Target-agnostic application facade shared by native tests and `wasm32` bindings.
///
/// The `last_error` mutex is never held across `.await` points.
pub struct WebAppController<S, R, A, K, I, E> {
    storage: S,
    auth: Arc<A>,
    clock: K,
    ids: I,
    events: E,
    runner: SyncRunner<S, R, K, E>,
    last_error: Arc<Mutex<Option<String>>>,
}

impl<S, R, A, K, I, E> WebAppController<S, R, A, K, I, E>
where
    S: StoragePort + Clone,
    R: RemoteSyncPort,
    A: AuthPort,
    K: ClockPort + Clone,
    I: IdGeneratorPort,
    E: SyncEventSink + Clone,
{
    pub fn new(
        storage: S,
        remote: R,
        auth: Arc<A>,
        clock: K,
        ids: I,
        events: E,
        policy: SyncPolicy,
    ) -> Self {
        let runner = SyncRunner::new(
            policy,
            storage.clone(),
            remote,
            clock.clone(),
            events.clone(),
        );
        Self {
            storage,
            auth,
            clock,
            ids,
            events,
            runner,
            last_error: Arc::new(Mutex::new(None)),
        }
    }

    fn set_last_error(&self, err: Option<String>) {
        *self.last_error.lock().unwrap_or_else(|e| e.into_inner()) = err;
    }

    fn get_last_error(&self) -> Option<String> {
        self.last_error
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    async fn after_mutation<T>(&self, data: T) -> Result<MutationResultDto<T>, AppError> {
        let directive = self.runner.notify_local_mutation().await?;
        Ok(MutationResultDto {
            data,
            sync_directive: directive.into(),
        })
    }

    // --- Account & Sync ---

    pub async fn get_account_status(&self) -> Result<AccountStatusDto, AppError> {
        let status = get_account_status(&self.storage, self.auth.as_ref(), &self.clock).await?;
        Ok(AccountStatusDto {
            signed_in: status.signed_in,
            user_id: status.user_id,
            email: status.email,
            pending_count: status.pending_count,
            last_synced_at: status.last_synced_at,
            sync_status: sync_status_str(self.runner.status()).to_owned(),
            last_error: self.get_last_error(),
        })
    }

    pub async fn sign_in(&self, req: SignInReq) -> Result<SignInResultDto, AppError> {
        let outcome = sign_in_and_sync(
            &self.storage,
            self.runner.remote(),
            self.auth.as_ref(),
            &self.clock,
            &self.ids,
            &self.events,
            Credentials {
                email: &req.email,
                password: &req.password,
            },
        )
        .await?;
        let sync_error = outcome.sync_error.map(|e| e.to_string());
        self.set_last_error(sync_error.clone());
        Ok(SignInResultDto {
            signed_in: true,
            user_id: outcome.session.user.id,
            email: outcome.session.user.email,
            sync_report: outcome.sync_report.map(Into::into),
            sync_error,
        })
    }

    pub async fn sign_out(&self) -> Result<(), AppError> {
        self.set_last_error(None);
        sign_out_and_clear(&self.storage, self.auth.as_ref(), &self.clock).await
    }

    pub async fn sync_now(&self) -> Result<SyncCycleDto, AppError> {
        let _ = self.runner.request_manual_sync();
        self.run_due_sync().await
    }

    pub fn on_foreground(&self) -> SyncDirectiveDto {
        self.runner.notify_foreground().into()
    }

    pub fn on_connectivity_restored(&self) -> SyncDirectiveDto {
        self.runner.notify_connectivity_restored().into()
    }

    pub fn on_timer_fired(&self) -> SyncDirectiveDto {
        self.runner.notify_timer_fired().into()
    }

    pub async fn run_due_sync(&self) -> Result<SyncCycleDto, AppError> {
        let Some(session) = self.auth.current_session(self.clock.now_ms()).await? else {
            return Err(AppError::Unauthenticated);
        };
        let res = self.runner.run_sync_cycle(&session.user.id).await;
        if let Some(err) = &res.error {
            self.set_last_error(Some(err.to_string()));
        } else if res.executed {
            self.set_last_error(None);
        }
        Ok(SyncCycleDto::from_result(res, self.runner.status()))
    }

    // --- Screen Queries ---

    pub async fn get_today_view(
        &self,
        date_key: &str,
        utc_offset_minutes: i32,
    ) -> Result<TodayViewDto, AppError> {
        let schedule =
            get_or_create_day_schedule(&self.storage, &self.clock, &self.ids, date_key).await?;
        let modes = list_day_modes(&self.storage).await?;
        let areas = list_goal_areas(&self.storage).await?;
        let templates = list_block_templates(&self.storage).await?;
        let all_goals = list_goals(&self.storage).await?;
        let active_goals: Vec<_> = all_goals
            .iter()
            .filter(|g| !g.archived && g.completed_at.is_none())
            .cloned()
            .collect();

        let area_by_id: BTreeMap<String, String> =
            areas.into_iter().map(|a| (a.meta.id, a.name)).collect();
        let tpl_area_by_id: BTreeMap<String, String> = templates
            .into_iter()
            .map(|t| (t.meta.id, t.area_id))
            .collect();
        let mut mb_tpl_by_id: BTreeMap<String, Option<String>> = BTreeMap::new();
        for mode in &modes {
            for mb in list_mode_blocks(&self.storage, &mode.meta.id).await? {
                mb_tpl_by_id.insert(mb.meta.id, mb.template_id);
            }
        }
        let goal_by_id: BTreeMap<String, (&str, Option<&str>)> = all_goals
            .iter()
            .map(|g| {
                (
                    g.meta.id.clone(),
                    (g.title.as_str(), g.target_date.as_deref()),
                )
            })
            .collect();

        let map_day_block = |b: &kaizen_domain::DayBlock| {
            let area_name = b
                .source_mode_block_id
                .as_deref()
                .and_then(|mb_id| mb_tpl_by_id.get(mb_id).and_then(|v| v.as_deref()))
                .and_then(|tid| tpl_area_by_id.get(tid))
                .and_then(|aid| area_by_id.get(aid))
                .cloned()
                .unwrap_or_else(|| category_default_area(b.category).to_owned());
            let (goal_title, goal_target_date) = b
                .goal_id
                .as_deref()
                .and_then(|gid| goal_by_id.get(gid))
                .map(|(t, d)| (Some((*t).to_owned()), d.map(str::to_owned)))
                .unwrap_or((None, None));
            DayBlockDto::from_domain(b, area_name, goal_title, goal_target_date)
        };

        let blocks: Vec<DayBlockDto> = schedule.blocks.iter().map(map_day_block).collect();
        let clock_info = local_clock_info(self.clock.now_ms(), utc_offset_minutes);
        let is_today = clock_info.date_key == date_key;
        let effective_minute = if is_today {
            clock_info.minute_of_day
        } else {
            0
        };
        let shutdown =
            evaluate_shutdown_state(&schedule.instance, &schedule.blocks, effective_minute);
        let pending_productive_blocks: Vec<DayBlockDto> = shutdown
            .pending_productive_blocks
            .iter()
            .map(map_day_block)
            .collect();

        let week_dates = get_iso_week_dates(date_key)?;
        let wk_start = week_dates[0].as_str();
        let wk_end = week_dates[6].as_str();
        let week_logs: Vec<_> = self
            .storage
            .list_all_records(SyncTable::HabitLogs)
            .await?
            .into_iter()
            .filter_map(|r| match r {
                SyncRecord::HabitLog(l)
                    if l.meta.is_active()
                        && l.date_key.as_str() >= wk_start
                        && l.date_key.as_str() <= wk_end =>
                {
                    Some(l)
                }
                _ => None,
            })
            .collect();
        let habit_progress = compute_weekly_habit_progress(&schedule.habits, &week_logs);
        let habit_progress_by_id: BTreeMap<String, _> = habit_progress
            .into_iter()
            .map(|p| (p.habit_id.clone(), p))
            .collect();
        let habits: Vec<HabitProgressDto> = schedule
            .habits
            .iter()
            .map(|h| {
                let done_today = schedule
                    .habit_logs
                    .iter()
                    .any(|l| l.habit_id == h.meta.id && l.completed);
                HabitProgressDto::from_parts(h, habit_progress_by_id.get(&h.meta.id), done_today)
            })
            .collect();

        let summary = get_weekly_overview(&self.storage, wk_start).await?;
        let mode_dtos = self.build_mode_dtos(&modes).await?;
        let mode_name = schedule
            .instance
            .mode_id
            .as_deref()
            .and_then(|mid| modes.iter().find(|m| m.meta.id == mid))
            .map(|m| m.name.clone())
            .unwrap_or_default();

        Ok(TodayViewDto {
            date_key: date_key.to_owned(),
            tomorrow_key: add_days(date_key, 1)?,
            current_minute: clock_info.minute_of_day,
            is_today,
            instance: DayInstanceDto::from_domain(&schedule.instance, mode_name),
            blocks,
            modes: mode_dtos,
            active_goals: active_goals.iter().map(GoalDto::from).collect(),
            habits,
            habit_logs: schedule.habit_logs.iter().map(HabitLogDto::from).collect(),
            is_shutdown_closed: shutdown.is_closed,
            is_shutdown_active: is_today && shutdown.is_shutdown_active,
            pending_productive_blocks,
            overtime_weekly_count: summary.overtime_blocks,
            overtime_weekly_minutes: summary.overtime_minutes,
            overall_goal_ratio: summary.overall_goal_ratio,
            overall_habit_ratio: summary.overall_habit_ratio,
        })
    }

    pub async fn get_goals_view(&self, date_key: &str) -> Result<GoalsViewDto, AppError> {
        let week_dates = get_iso_week_dates(date_key)?;
        let wk_start = week_dates[0].as_str();
        let wk_end = week_dates[6].as_str();

        let areas = list_goal_areas(&self.storage).await?;
        let goals = list_goals(&self.storage).await?;
        let templates = list_block_templates(&self.storage).await?;
        let efforts = get_goal_lifetime_efforts(&self.storage).await?;

        let week_blocks: Vec<_> = self
            .storage
            .list_all_records(SyncTable::DayBlocks)
            .await?
            .into_iter()
            .filter_map(|r| match r {
                SyncRecord::DayBlock(b)
                    if b.meta.is_active()
                        && b.date_key.as_str() >= wk_start
                        && b.date_key.as_str() <= wk_end =>
                {
                    Some(b)
                }
                _ => None,
            })
            .collect();
        let weekly_progress: BTreeMap<String, _> =
            compute_weekly_goal_progress(&goals, &week_blocks)
                .into_iter()
                .map(|p| (p.goal_id.clone(), p))
                .collect();

        let area_dtos: Vec<GoalAreaDto> = areas
            .iter()
            .map(|a| {
                let g_cnt = goals.iter().filter(|g| g.area_id == a.meta.id).count();
                let t_cnt = templates.iter().filter(|t| t.area_id == a.meta.id).count();
                GoalAreaDto::from_domain(a, g_cnt, t_cnt)
            })
            .collect();

        let active_goals: Vec<GoalWithProgressDto> = goals
            .iter()
            .filter(|g| !g.archived && g.completed_at.is_none())
            .map(|g| {
                let effort = efforts.get(&g.meta.id).copied().unwrap_or_default();
                GoalWithProgressDto::from_parts(g, weekly_progress.get(&g.meta.id), effort)
            })
            .collect();

        let mut completed_raw: Vec<_> = goals
            .iter()
            .filter(|g| !g.archived && g.completed_at.is_some())
            .collect();
        completed_raw.sort_by_key(|a| std::cmp::Reverse(a.completed_at));
        let completed_goals: Vec<GoalWithProgressDto> = completed_raw
            .into_iter()
            .map(|g| {
                let effort = efforts.get(&g.meta.id).copied().unwrap_or_default();
                GoalWithProgressDto::from_parts(g, None, effort)
            })
            .collect();

        Ok(GoalsViewDto {
            week_start_key: wk_start.to_owned(),
            areas: area_dtos,
            active_goals,
            completed_goals,
        })
    }

    pub async fn get_modes_view(&self) -> Result<ModesViewDto, AppError> {
        let modes = list_day_modes(&self.storage).await?;
        let areas = list_goal_areas(&self.storage).await?;
        let goals = list_goals(&self.storage).await?;
        let templates = list_block_templates(&self.storage).await?;
        let habits: Vec<HabitDto> = list_habits(&self.storage)
            .await?
            .into_iter()
            .filter(|h| !h.archived)
            .map(|h| HabitDto::from(&h))
            .collect();

        let area_by_id: BTreeMap<String, String> = areas
            .iter()
            .map(|a| (a.meta.id.clone(), a.name.clone()))
            .collect();

        let mode_dtos = self.build_mode_dtos(&modes).await?;
        let mut slot_counts: BTreeMap<String, usize> = BTreeMap::new();
        for m in &mode_dtos {
            for b in &m.blocks {
                if let Some(tid) = &b.template_id {
                    *slot_counts.entry(tid.clone()).or_insert(0) += 1;
                }
            }
        }

        let template_dtos: Vec<BlockTemplateDto> = templates
            .iter()
            .map(|t| {
                BlockTemplateDto::from_domain(
                    t,
                    area_by_id
                        .get(&t.area_id)
                        .cloned()
                        .unwrap_or_else(|| "Custom".to_owned()),
                    slot_counts.get(&t.meta.id).copied().unwrap_or(0),
                )
            })
            .collect();

        let area_dtos: Vec<GoalAreaDto> = areas
            .iter()
            .map(|a| {
                let g_cnt = goals.iter().filter(|g| g.area_id == a.meta.id).count();
                let t_cnt = templates.iter().filter(|t| t.area_id == a.meta.id).count();
                GoalAreaDto::from_domain(a, g_cnt, t_cnt)
            })
            .collect();

        Ok(ModesViewDto {
            modes: mode_dtos,
            templates: template_dtos,
            areas: area_dtos,
            habits,
        })
    }

    pub async fn get_kaizen_view(
        &self,
        anchor_date_key: &str,
        window_weeks: u32,
    ) -> Result<KaizenViewDto, AppError> {
        let week_start_key = get_iso_week_start(anchor_date_key)?;
        let summary = get_weekly_overview(&self.storage, &week_start_key).await?;
        let trend = get_kaizen_range_trend(&self.storage, anchor_date_key, window_weeks).await?;
        let review = get_kaizen_review(&self.storage, &week_start_key)
            .await?
            .as_ref()
            .map(KaizenReviewDto::from);

        let goals = list_goals(&self.storage).await?;
        let habits: Vec<_> = list_habits(&self.storage)
            .await?
            .into_iter()
            .filter(|h| !h.archived)
            .collect();
        let week_dates = get_iso_week_dates(&week_start_key)?;
        let wk_start = week_dates[0].as_str();
        let wk_end = week_dates[6].as_str();
        let week_blocks: Vec<_> = self
            .storage
            .list_all_records(SyncTable::DayBlocks)
            .await?
            .into_iter()
            .filter_map(|r| match r {
                SyncRecord::DayBlock(b)
                    if b.meta.is_active()
                        && b.date_key.as_str() >= wk_start
                        && b.date_key.as_str() <= wk_end =>
                {
                    Some(b)
                }
                _ => None,
            })
            .collect();
        let week_logs: Vec<_> = self
            .storage
            .list_all_records(SyncTable::HabitLogs)
            .await?
            .into_iter()
            .filter_map(|r| match r {
                SyncRecord::HabitLog(l)
                    if l.meta.is_active()
                        && l.date_key.as_str() >= wk_start
                        && l.date_key.as_str() <= wk_end =>
                {
                    Some(l)
                }
                _ => None,
            })
            .collect();

        let goal_title_by_id: BTreeMap<String, String> = goals
            .iter()
            .map(|g| (g.meta.id.clone(), g.title.clone()))
            .collect();
        let goal_progress: Vec<KaizenGoalProgressDto> =
            compute_weekly_goal_progress(&goals, &week_blocks)
                .into_iter()
                .map(|p| KaizenGoalProgressDto {
                    title: goal_title_by_id
                        .get(&p.goal_id)
                        .cloned()
                        .unwrap_or_default(),
                    goal_id: p.goal_id,
                    target_unit: p.target_unit.as_str().to_owned(),
                    target: p.target,
                    earned: p.earned,
                    ratio: p.ratio,
                })
                .collect();

        let habit_progress_by_id: BTreeMap<String, _> =
            compute_weekly_habit_progress(&habits, &week_logs)
                .into_iter()
                .map(|p| (p.habit_id.clone(), p))
                .collect();
        let habit_progress: Vec<HabitProgressDto> = habits
            .iter()
            .map(|h| HabitProgressDto::from_parts(h, habit_progress_by_id.get(&h.meta.id), false))
            .collect();

        Ok(KaizenViewDto {
            week_start_key,
            summary: summary.into(),
            trend: trend.into(),
            review,
            goal_progress,
            habit_progress,
        })
    }

    async fn build_mode_dtos(
        &self,
        modes: &[kaizen_domain::DayMode],
    ) -> Result<Vec<DayModeDto>, AppError> {
        let mut out = Vec::with_capacity(modes.len());
        for m in modes {
            let mbs = list_mode_blocks(&self.storage, &m.meta.id).await?;
            let dtos = mbs.iter().map(ModeBlockDto::from).collect();
            out.push(DayModeDto::from_domain(m, dtos));
        }
        Ok(out)
    }

    // --- Today Mutations ---

    pub async fn switch_day_mode(
        &self,
        date_key: &str,
        mode_id: &str,
    ) -> Result<MutationResultDto<()>, AppError> {
        switch_day_mode(&self.storage, &self.clock, &self.ids, date_key, mode_id).await?;
        self.after_mutation(()).await
    }

    pub async fn update_block_status(
        &self,
        req: UpdateBlockStatusReq,
    ) -> Result<MutationResultDto<()>, AppError> {
        let status = BlockStatus::from_str_opt(&req.status)
            .ok_or_else(|| AppError::Sync(format!("invalid block status: {}", req.status)))?;
        let goal_id = req.goal_id.as_ref().map(|inner| inner.as_deref());
        update_block_status(
            &self.storage,
            &self.clock,
            &UpdateBlockStatusInput {
                block_id: &req.block_id,
                status,
                actual_minutes: req.actual_minutes,
                friction_tag: parse_friction_opt(req.friction_tag.as_deref()),
                friction_note: &req.friction_note,
                goal_id,
            },
        )
        .await?;
        self.after_mutation(()).await
    }

    pub async fn reschedule_block_time(
        &self,
        req: RescheduleBlockReq,
    ) -> Result<MutationResultDto<()>, AppError> {
        reschedule_block_time(
            &self.storage,
            &self.clock,
            &RescheduleBlockInput {
                block_id: &req.block_id,
                start_minute: req.start_minute,
                end_minute: req.end_minute,
                friction_tag: parse_friction_opt(req.friction_tag.as_deref()),
                friction_note: &req.friction_note,
            },
        )
        .await?;
        self.after_mutation(()).await
    }

    pub async fn move_block_to_date(
        &self,
        req: MoveBlockReq,
    ) -> Result<MutationResultDto<()>, AppError> {
        move_block_to_date(
            &self.storage,
            &self.clock,
            &self.ids,
            &MoveBlockInput {
                block_id: &req.block_id,
                target_date_key: &req.target_date_key,
                friction_tag: parse_friction_opt(req.friction_tag.as_deref()),
                friction_note: &req.friction_note,
                target_start: req.target_start,
                target_end: req.target_end,
            },
        )
        .await?;
        self.after_mutation(()).await
    }

    pub async fn add_ad_hoc_block(
        &self,
        req: AddAdHocBlockReq,
    ) -> Result<MutationResultDto<String>, AppError> {
        let block = add_ad_hoc_block(
            &self.storage,
            &self.clock,
            &self.ids,
            &AddAdHocBlockInput {
                date_key: &req.date_key,
                title: &req.title,
                category: BlockCategory::parse_or_custom(&req.category),
                color: BlockColor::normalize(&req.color),
                start_minute: req.start_minute,
                end_minute: req.end_minute,
                goal_id: req.goal_id.as_deref(),
                is_overtime: req.is_overtime,
            },
        )
        .await?;
        self.after_mutation(block.meta.id).await
    }

    pub async fn complete_day_shutdown(
        &self,
        date_key: &str,
    ) -> Result<MutationResultDto<()>, AppError> {
        complete_day_shutdown(&self.storage, &self.clock, &self.ids, date_key).await?;
        self.after_mutation(()).await
    }

    pub async fn toggle_habit_log(
        &self,
        habit_id: &str,
        date_key: &str,
        completed: bool,
    ) -> Result<MutationResultDto<()>, AppError> {
        toggle_habit_log(
            &self.storage,
            &self.clock,
            &self.ids,
            habit_id,
            date_key,
            completed,
        )
        .await?;
        self.after_mutation(()).await
    }

    // --- Goals & Areas Mutations ---

    pub async fn create_goal_area(
        &self,
        name: &str,
    ) -> Result<MutationResultDto<String>, AppError> {
        let area = create_goal_area(&self.storage, &self.clock, &self.ids, name).await?;
        self.after_mutation(area.meta.id).await
    }

    pub async fn update_goal_area(
        &self,
        area_id: &str,
        name: &str,
    ) -> Result<MutationResultDto<()>, AppError> {
        update_goal_area(&self.storage, &self.clock, area_id, name).await?;
        self.after_mutation(()).await
    }

    pub async fn delete_goal_area(&self, area_id: &str) -> Result<MutationResultDto<()>, AppError> {
        delete_goal_area(&self.storage, &self.clock, area_id).await?;
        self.after_mutation(()).await
    }

    pub async fn create_goal(&self, req: GoalReq) -> Result<MutationResultDto<String>, AppError> {
        let goal = create_goal(
            &self.storage,
            &self.clock,
            &self.ids,
            &GoalInput {
                title: &req.title,
                area_id: &req.area_id,
                target_unit: GoalTargetUnit::parse_or_minutes(&req.target_unit),
                weekly_target: req.weekly_target,
                target_date: req.target_date.as_deref(),
            },
        )
        .await?;
        self.after_mutation(goal.meta.id).await
    }

    pub async fn update_goal(
        &self,
        goal_id: &str,
        req: GoalReq,
    ) -> Result<MutationResultDto<()>, AppError> {
        update_goal(
            &self.storage,
            &self.clock,
            goal_id,
            &GoalInput {
                title: &req.title,
                area_id: &req.area_id,
                target_unit: GoalTargetUnit::parse_or_minutes(&req.target_unit),
                weekly_target: req.weekly_target,
                target_date: req.target_date.as_deref(),
            },
        )
        .await?;
        self.after_mutation(()).await
    }

    pub async fn set_goal_completed(
        &self,
        goal_id: &str,
        completed: bool,
    ) -> Result<MutationResultDto<()>, AppError> {
        set_goal_completed(&self.storage, &self.clock, goal_id, completed).await?;
        self.after_mutation(()).await
    }

    pub async fn archive_goal(&self, goal_id: &str) -> Result<MutationResultDto<()>, AppError> {
        archive_goal(&self.storage, &self.clock, goal_id).await?;
        self.after_mutation(()).await
    }

    pub async fn delete_goal(&self, goal_id: &str) -> Result<MutationResultDto<()>, AppError> {
        delete_goal(&self.storage, &self.clock, goal_id).await?;
        self.after_mutation(()).await
    }

    pub async fn reorder_goals(
        &self,
        source_goal_id: &str,
        target_goal_id: &str,
    ) -> Result<MutationResultDto<()>, AppError> {
        reorder_goals(&self.storage, &self.clock, source_goal_id, target_goal_id).await?;
        self.after_mutation(()).await
    }

    // --- Modes, Templates & Habits Mutations ---

    pub async fn create_day_mode(
        &self,
        req: DayModeReq,
    ) -> Result<MutationResultDto<String>, AppError> {
        let mode = create_day_mode(
            &self.storage,
            &self.clock,
            &self.ids,
            &DayModeInput {
                name: &req.name,
                shutdown_minute: req.shutdown_minute,
                weekdays: req.weekdays,
            },
        )
        .await?;
        self.after_mutation(mode.meta.id).await
    }

    pub async fn update_day_mode(
        &self,
        mode_id: &str,
        req: DayModeReq,
    ) -> Result<MutationResultDto<()>, AppError> {
        update_day_mode(
            &self.storage,
            &self.clock,
            mode_id,
            &DayModeInput {
                name: &req.name,
                shutdown_minute: req.shutdown_minute,
                weekdays: req.weekdays,
            },
        )
        .await?;
        self.after_mutation(()).await
    }

    pub async fn delete_day_mode(&self, mode_id: &str) -> Result<MutationResultDto<()>, AppError> {
        delete_day_mode(&self.storage, &self.clock, mode_id).await?;
        self.after_mutation(()).await
    }

    pub async fn create_block_template(
        &self,
        req: BlockTemplateReq,
    ) -> Result<MutationResultDto<String>, AppError> {
        let tpl = create_block_template(
            &self.storage,
            &self.clock,
            &self.ids,
            &BlockTemplateInput {
                title: &req.title,
                area_id: &req.area_id,
                is_rest: req.is_rest,
                goal_id: req.goal_id.as_deref(),
                color: BlockColor::normalize(&req.color),
            },
        )
        .await?;
        self.after_mutation(tpl.meta.id).await
    }

    pub async fn update_block_template(
        &self,
        template_id: &str,
        req: BlockTemplateReq,
    ) -> Result<MutationResultDto<()>, AppError> {
        update_block_template(
            &self.storage,
            &self.clock,
            template_id,
            &BlockTemplateInput {
                title: &req.title,
                area_id: &req.area_id,
                is_rest: req.is_rest,
                goal_id: req.goal_id.as_deref(),
                color: BlockColor::normalize(&req.color),
            },
        )
        .await?;
        self.after_mutation(()).await
    }

    pub async fn delete_block_template(
        &self,
        template_id: &str,
    ) -> Result<MutationResultDto<()>, AppError> {
        delete_block_template(&self.storage, &self.clock, template_id).await?;
        self.after_mutation(()).await
    }

    pub async fn add_mode_block(
        &self,
        req: AddModeBlockReq,
    ) -> Result<MutationResultDto<String>, AppError> {
        let mb = add_mode_block(
            &self.storage,
            &self.clock,
            &self.ids,
            &AddModeBlockInput {
                mode_id: &req.mode_id,
                template_id: req.template_id.as_deref(),
                title: &req.title,
                category: BlockCategory::parse_or_custom(&req.category),
                color: BlockColor::normalize(&req.color),
                start_minute: req.start_minute,
                end_minute: req.end_minute,
                goal_id: req.goal_id.as_deref(),
            },
        )
        .await?;
        self.after_mutation(mb.meta.id).await
    }

    pub async fn update_mode_block_time(
        &self,
        block_id: &str,
        start_minute: i32,
        end_minute: i32,
    ) -> Result<MutationResultDto<()>, AppError> {
        update_mode_block_time(
            &self.storage,
            &self.clock,
            block_id,
            start_minute,
            end_minute,
        )
        .await?;
        self.after_mutation(()).await
    }

    pub async fn update_mode_block(
        &self,
        req: UpdateModeBlockReq,
    ) -> Result<MutationResultDto<()>, AppError> {
        update_mode_block(
            &self.storage,
            &self.clock,
            &UpdateModeBlockInput {
                block_id: &req.block_id,
                title: &req.title,
                category: BlockCategory::parse_or_custom(&req.category),
                color: BlockColor::normalize(&req.color),
                start_minute: req.start_minute,
                end_minute: req.end_minute,
                goal_id: req.goal_id.as_deref(),
            },
        )
        .await?;
        self.after_mutation(()).await
    }

    pub async fn delete_mode_block(
        &self,
        block_id: &str,
    ) -> Result<MutationResultDto<()>, AppError> {
        delete_mode_block(&self.storage, &self.clock, block_id).await?;
        self.after_mutation(()).await
    }

    pub async fn create_habit(&self, req: HabitReq) -> Result<MutationResultDto<String>, AppError> {
        let habit = create_habit(
            &self.storage,
            &self.clock,
            &self.ids,
            &req.title,
            req.weekly_target_days,
        )
        .await?;
        self.after_mutation(habit.meta.id).await
    }

    pub async fn update_habit(
        &self,
        habit_id: &str,
        req: HabitReq,
    ) -> Result<MutationResultDto<()>, AppError> {
        update_habit(
            &self.storage,
            &self.clock,
            habit_id,
            &req.title,
            req.weekly_target_days,
        )
        .await?;
        self.after_mutation(()).await
    }

    pub async fn archive_habit(&self, habit_id: &str) -> Result<MutationResultDto<()>, AppError> {
        archive_habit(&self.storage, &self.clock, habit_id).await?;
        self.after_mutation(()).await
    }

    pub async fn reorder_habits(
        &self,
        source_habit_id: &str,
        target_habit_id: &str,
    ) -> Result<MutationResultDto<()>, AppError> {
        reorder_habits(&self.storage, &self.clock, source_habit_id, target_habit_id).await?;
        self.after_mutation(()).await
    }

    // --- Kaizen Mutations ---

    pub async fn save_kaizen_review(
        &self,
        req: SaveReviewReq,
    ) -> Result<MutationResultDto<()>, AppError> {
        save_kaizen_review(
            &self.storage,
            &self.clock,
            &self.ids,
            &req.week_start_key,
            &req.keep_note,
            &req.adjust_note,
        )
        .await?;
        self.after_mutation(()).await
    }

    // --- Pure Drag / Resize Math Helpers ---

    pub fn compute_drag_move(req: &DragCalcReq) -> TimeRangeResultDto {
        let ranges: Vec<TimeRangeBlock> = req
            .blocks
            .iter()
            .map(|b| TimeRangeBlock {
                id: b.id.clone(),
                title: b.title.clone(),
                start_minute: b.start_minute,
                end_minute: b.end_minute,
            })
            .collect();
        let (start_minute, end_minute) = compute_non_overlapping_move(
            &ranges,
            &req.block_id,
            req.orig_start,
            req.orig_end,
            req.delta_minutes,
        );
        TimeRangeResultDto {
            start_minute,
            end_minute,
        }
    }

    pub fn compute_resize_start(req: &DragCalcReq) -> TimeRangeResultDto {
        let ranges: Vec<TimeRangeBlock> = req
            .blocks
            .iter()
            .map(|b| TimeRangeBlock {
                id: b.id.clone(),
                title: b.title.clone(),
                start_minute: b.start_minute,
                end_minute: b.end_minute,
            })
            .collect();
        let start_minute = compute_non_overlapping_resize_start(
            &ranges,
            &req.block_id,
            req.orig_start,
            req.orig_end,
            req.delta_minutes,
        );
        TimeRangeResultDto {
            start_minute,
            end_minute: req.orig_end,
        }
    }

    pub fn compute_resize_end(req: &DragCalcReq) -> TimeRangeResultDto {
        let ranges: Vec<TimeRangeBlock> = req
            .blocks
            .iter()
            .map(|b| TimeRangeBlock {
                id: b.id.clone(),
                title: b.title.clone(),
                start_minute: b.start_minute,
                end_minute: b.end_minute,
            })
            .collect();
        let end_minute = compute_non_overlapping_resize_end(
            &ranges,
            &req.block_id,
            req.orig_start,
            req.orig_end,
            req.delta_minutes,
        );
        TimeRangeResultDto {
            start_minute: req.orig_start,
            end_minute,
        }
    }
}
