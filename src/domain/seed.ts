import type {
  DayMode,
  Goal,
  GoalMilestone,
  Habit,
  IdGenerator,
  ModeBlock,
} from './types.ts';

export interface StarterSeed {
  dayModes: DayMode[];
  modeBlocks: ModeBlock[];
  goals: Goal[];
  goalMilestones: GoalMilestone[];
  habits: Habit[];
}

/** Build the editable starter routine seeded on first launch when the database is empty. */
export function buildStarterSeed(nowMs: number, nextId: IdGenerator): StarterSeed {
  const workdayId = nextId();
  const weekendId = nextId();
  const milestoneGoalId = nextId();
  const readingGoalId = nextId();
  const exerciseGoalId = nextId();

  const dayModes: DayMode[] = [
    {
      id: workdayId,
      user_id: null,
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
      user_id: null,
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
      user_id: null,
      mode_id: workdayId,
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
      user_id: null,
      mode_id: workdayId,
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
      user_id: null,
      mode_id: workdayId,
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
      user_id: null,
      mode_id: workdayId,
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
      user_id: null,
      mode_id: weekendId,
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
      user_id: null,
      mode_id: weekendId,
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
      user_id: null,
      mode_id: weekendId,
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
      user_id: null,
      title: 'Ship Core Product MVP',
      area: 'work',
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
      user_id: null,
      title: 'Technical Reading',
      area: 'study',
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
      user_id: null,
      title: 'Weekly Training',
      area: 'exercise',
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
      user_id: null,
      goal_id: milestoneGoalId,
      title: 'Define core workflow & data model',
      sort_order: 0,
      completed_at: null,
      updated_at: nowMs,
      deleted_at: null,
      sync_state: 'pending',
    },
    {
      id: nextId(),
      user_id: null,
      goal_id: milestoneGoalId,
      title: 'Build first working prototype',
      sort_order: 1,
      completed_at: null,
      updated_at: nowMs,
      deleted_at: null,
      sync_state: 'pending',
    },
    {
      id: nextId(),
      user_id: null,
      goal_id: milestoneGoalId,
      title: 'Test daily routine & refine friction points',
      sort_order: 2,
      completed_at: null,
      updated_at: nowMs,
      deleted_at: null,
      sync_state: 'pending',
    },
  ];

  const habits: Habit[] = [
    {
      id: nextId(),
      user_id: null,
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
      user_id: null,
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
      user_id: null,
      title: 'Screen-free Wind-down',
      weekly_target_days: 5,
      sort_order: 2,
      archived: false,
      updated_at: nowMs,
      deleted_at: null,
      sync_state: 'pending',
    },
  ];

  return { dayModes, modeBlocks, goals, goalMilestones, habits };
}
