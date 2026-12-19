-- Add missing leading-column foreign key indexes and tighten sync_seq grant.

create index if not exists idx_mode_blocks_goal
  on public.mode_blocks (goal_id)
  where goal_id is not null;

create index if not exists idx_day_instances_mode
  on public.day_instances (mode_id)
  where mode_id is not null;

create index if not exists idx_day_blocks_goal
  on public.day_blocks (goal_id)
  where goal_id is not null;

create index if not exists idx_habit_logs_habit
  on public.habit_logs (habit_id);

-- USAGE is sufficient for nextval() inside the SECURITY INVOKER trigger.
revoke select on sequence public.sync_seq from authenticated;
