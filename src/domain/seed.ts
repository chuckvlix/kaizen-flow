import {
  DEFAULT_GOAL_AREA_KEYS,
  DEFAULT_GOAL_AREA_LABELS,
  type BlockTemplate,
  type DayMode,
  type Goal,
  type GoalAreaRecord,
  type GoalMilestone,
  type Habit,
  type IdGenerator,
  type ModeBlock,
} from './types.ts';

export interface StarterSeed {
  goalAreas: GoalAreaRecord[];
  blockTemplates: BlockTemplate[];
  dayModes: DayMode[];
  modeBlocks: ModeBlock[];
  goals: Goal[];
  goalMilestones: GoalMilestone[];
  habits: Habit[];
}

/** Build the 4 editable starter goal areas (Work, Study, Exercise, Personal). */
export function buildDefaultGoalAreas(
  nowMs: number,
  nextId: IdGenerator = () => crypto.randomUUID(),
  userId: string | null = null,
): GoalAreaRecord[] {
  return DEFAULT_GOAL_AREA_KEYS.map((key, index) => ({
    id: nextId(),
    user_id: userId,
    name: DEFAULT_GOAL_AREA_LABELS[key],
    sort_order: index,
    updated_at: nowMs,
    deleted_at: null,
    sync_state: 'pending',
  }));
}

/** Build the editable starter routine seeded for a new user when no data exists. */
export function buildStarterSeed(
  nowMs: number,
  nextId: IdGenerator,
  userId: string | null = null,
): StarterSeed {
  const goalAreas = buildDefaultGoalAreas(nowMs, nextId, userId);
  const workAreaId = goalAreas[0].id;
  const studyAreaId = goalAreas[1].id;
  const exerciseAreaId = goalAreas[2].id;
  const personalAreaId = goalAreas[3].id;
  const workdayId = nextId();
  const weekendId = nextId();
  const milestoneGoalId = nextId();
  const readingGoalId = nextId();
  const exerciseGoalId = nextId();

  const blockTemplates: BlockTemplate[] = [
    {
      id: nextId(),
      user_id: userId,
      title: 'Morning Deep Work',
      area_id: workAreaId,
      is_rest: false,
      goal_id: milestoneGoalId,
      sort_order: 0,
      updated_at: nowMs,
      deleted_at: null,
      sync_state: 'pending',
    },
    {
      id: nextId(),
      user_id: userId,
      title: 'Strength & Cardio',
      area_id: exerciseAreaId,
      is_rest: false,
      goal_id: exerciseGoalId,
      sort_order: 1,
      updated_at: nowMs,
      deleted_at: null,
      sync_state: 'pending',
    },
    {
      id: nextId(),
      user_id: userId,
      title: 'Focused Study / Reading',
      area_id: studyAreaId,
      is_rest: false,
      goal_id: readingGoalId,
      sort_order: 2,
      updated_at: nowMs,
      deleted_at: null,
      sync_state: 'pending',
    },
    {
      id: nextId(),
      user_id: userId,
      title: 'Evening Wind-down',
      area_id: personalAreaId,
      is_rest: true,
      goal_id: null,
      sort_order: 3,
      updated_at: nowMs,
      deleted_at: null,
      sync_state: 'pending',
    },
    {
      id: nextId(),
      user_id: userId,
      title: 'Morning Mobility & Walk',
      area_id: exerciseAreaId,
      is_rest: false,
      goal_id: exerciseGoalId,
      sort_order: 4,
      updated_at: nowMs,
      deleted_at: null,
      sync_state: 'pending',
    },
    {
      id: nextId(),
      user_id: userId,
      title: 'Deep Reading Session',
      area_id: studyAreaId,
      is_rest: false,
      goal_id: readingGoalId,
      sort_order: 5,
      updated_at: nowMs,
      deleted_at: null,
      sync_state: 'pending',
    },
    {
      id: nextId(),
      user_id: userId,
      title: 'Weekly Recovery & Reset',
      area_id: personalAreaId,
      is_rest: true,
      goal_id: null,
      sort_order: 6,
      updated_at: nowMs,
      deleted_at: null,
      sync_state: 'pending',
    },
  ];

  const dayModes: DayMode[] = [
    {
      id: workdayId,
      user_id: userId,
      name: 'Workday',
      shutdown_minute: 19 * 60, // 19:00
      weekdays: [1, 2, 3, 4, 5],
      is_default: true,
      sort_order: 0,
      updated_at: nowMs,
      deleted_at: null,
      sync_state: 'pending',
    },
    {
      id: weekendId,
      user_id: userId,
      name: 'Weekend',
      shutdown_minute: 18 * 60, // 18:00
      weekdays: [0, 6],
      is_default: false,
      sort_order: 1,
      updated_at: nowMs,
      deleted_at: null,
      sync_state: 'pending',
    },
  ];

  const modeBlocks: ModeBlock[] = [
    {
      id: nextId(),
      user_id: userId,
      mode_id: workdayId,
      template_id: blockTemplates[0].id,
      title: 'Morning Deep Work',
      category: 'deep_work',
      start_minute: 8 * 60 + 30,
      end_minute: 10 * 60 + 30,
      goal_id: milestoneGoalId,
      sort_order: 0,
      updated_at: nowMs,
      deleted_at: null,
      sync_state: 'pending',
    },
    {
      id: nextId(),
      user_id: userId,
      mode_id: workdayId,
      template_id: blockTemplates[1].id,
      title: 'Strength & Cardio',
      category: 'exercise',
      start_minute: 12 * 60 + 30,
      end_minute: 13 * 60 + 30,
      goal_id: exerciseGoalId,
      sort_order: 1,
      updated_at: nowMs,
      deleted_at: null,
      sync_state: 'pending',
    },
    {
      id: nextId(),
      user_id: userId,
      mode_id: workdayId,
      template_id: blockTemplates[2].id,
      title: 'Focused Study / Reading',
      category: 'study',
      start_minute: 16 * 60,
      end_minute: 17 * 60,
      goal_id: readingGoalId,
      sort_order: 2,
      updated_at: nowMs,
      deleted_at: null,
      sync_state: 'pending',
    },
    {
      id: nextId(),
      user_id: userId,
      mode_id: workdayId,
      template_id: blockTemplates[3].id,
      title: 'Evening Wind-down',
      category: 'rest',
      start_minute: 19 * 60,
      end_minute: 20 * 60,
      goal_id: null,
      sort_order: 3,
      updated_at: nowMs,
      deleted_at: null,
      sync_state: 'pending',
    },
    {
      id: nextId(),
      user_id: userId,
      mode_id: weekendId,
      template_id: blockTemplates[4].id,
      title: 'Morning Mobility & Walk',
      category: 'exercise',
      start_minute: 10 * 60,
      end_minute: 11 * 60,
      goal_id: exerciseGoalId,
      sort_order: 0,
      updated_at: nowMs,
      deleted_at: null,
      sync_state: 'pending',
    },
    {
      id: nextId(),
      user_id: userId,
      mode_id: weekendId,
      template_id: blockTemplates[5].id,
      title: 'Deep Reading Session',
      category: 'study',
      start_minute: 11 * 60 + 30,
      end_minute: 12 * 60 + 30,
      goal_id: readingGoalId,
      sort_order: 1,
      updated_at: nowMs,
      deleted_at: null,
      sync_state: 'pending',
    },
    {
      id: nextId(),
      user_id: userId,
      mode_id: weekendId,
      template_id: blockTemplates[6].id,
      title: 'Weekly Recovery & Reset',
      category: 'rest',
      start_minute: 18 * 60,
      end_minute: 19 * 60,
      goal_id: null,
      sort_order: 2,
      updated_at: nowMs,
      deleted_at: null,
      sync_state: 'pending',
    },
  ];

  const goals: Goal[] = [
    {
      id: milestoneGoalId,
      user_id: userId,
      title: 'Ship Core Product MVP',
      area_id: workAreaId,
      area: 'Work',
      target_unit: 'minutes',
      weekly_target: 480, // 8 hours / week
      has_milestones: true,
      archived: false,
      updated_at: nowMs,
      deleted_at: null,
      sync_state: 'pending',
    },
    {
      id: readingGoalId,
      user_id: userId,
      title: 'Technical Reading',
      area_id: studyAreaId,
      area: 'Study',
      target_unit: 'minutes',
      weekly_target: 240, // 4 hours / week
      has_milestones: false,
      archived: false,
      updated_at: nowMs,
      deleted_at: null,
      sync_state: 'pending',
    },
    {
      id: exerciseGoalId,
      user_id: userId,
      title: 'Weekly Training',
      area_id: exerciseAreaId,
      area: 'Exercise',
      target_unit: 'sessions',
      weekly_target: 4,
      has_milestones: false,
      archived: false,
      updated_at: nowMs,
      deleted_at: null,
      sync_state: 'pending',
    },
  ];

  const goalMilestones: GoalMilestone[] = [
    {
      id: nextId(),
      user_id: userId,
      goal_id: milestoneGoalId,
      title: 'Define core workflow & data model',
      sort_order: 0,
      completed_at: null,
      due_date: null,
      updated_at: nowMs,
      deleted_at: null,
      sync_state: 'pending',
    },
    {
      id: nextId(),
      user_id: userId,
      goal_id: milestoneGoalId,
      title: 'Build first working prototype',
      sort_order: 1,
      completed_at: null,
      due_date: null,
      updated_at: nowMs,
      deleted_at: null,
      sync_state: 'pending',
    },
    {
      id: nextId(),
      user_id: userId,
      goal_id: milestoneGoalId,
      title: 'Test daily routine & refine friction points',
      sort_order: 2,
      completed_at: null,
      due_date: null,
      updated_at: nowMs,
      deleted_at: null,
      sync_state: 'pending',
    },
  ];

  const habits: Habit[] = [
    {
      id: nextId(),
      user_id: userId,
      title: 'Hydration (2L)',
      weekly_target_days: 6,
      sort_order: 0,
      archived: false,
      updated_at: nowMs,
      deleted_at: null,
      sync_state: 'pending',
    },
    {
      id: nextId(),
      user_id: userId,
      title: '10-min Mobility',
      weekly_target_days: 5,
      sort_order: 1,
      archived: false,
      updated_at: nowMs,
      deleted_at: null,
      sync_state: 'pending',
    },
    {
      id: nextId(),
      user_id: userId,
      title: 'Screen-free Wind-down',
      weekly_target_days: 5,
      sort_order: 2,
      archived: false,
      updated_at: nowMs,
      deleted_at: null,
      sync_state: 'pending',
    },
  ];

  return { goalAreas, blockTemplates, dayModes, modeBlocks, goals, goalMilestones, habits };
}
