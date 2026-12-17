-- Kaizen Flow initial schema with strict per-user Row Level Security (RLS).

create table if not exists public.day_modes (
  id uuid primary key,
  user_id uuid not null default auth.uid(),
  name text not null,
  shutdown_minute integer not null check (shutdown_minute >= 0 and shutdown_minute < 1440),
  weekdays integer[] not null default '{}',
  is_default boolean not null default false,
  sort_order integer not null default 0,
  updated_at bigint not null,
  deleted_at bigint null
);

create table if not exists public.goals (
  id uuid primary key,
  user_id uuid not null default auth.uid(),
  title text not null,
  area text not null,
  target_unit text not null,
  weekly_target integer not null check (weekly_target >= 1),
  has_milestones boolean not null default false,
  archived boolean not null default false,
  updated_at bigint not null,
  deleted_at bigint null
);

create table if not exists public.mode_blocks (
  id uuid primary key,
  user_id uuid not null default auth.uid(),
  mode_id uuid not null references public.day_modes(id) on delete cascade,
  title text not null,
  category text not null,
  start_minute integer not null check (start_minute >= 0 and start_minute < 1440),
  end_minute integer not null check (end_minute > start_minute and end_minute <= 1440),
  goal_id uuid null references public.goals(id) on delete set null,
  sort_order integer not null default 0,
  updated_at bigint not null,
  deleted_at bigint null
);

create table if not exists public.goal_milestones (
  id uuid primary key,
  user_id uuid not null default auth.uid(),
  goal_id uuid not null references public.goals(id) on delete cascade,
  title text not null,
  sort_order integer not null default 0,
  completed_at bigint null,
  updated_at bigint not null,
  deleted_at bigint null
);

create table if not exists public.day_instances (
  id uuid primary key,
  user_id uuid not null default auth.uid(),
  date_key text not null,
  mode_id uuid null references public.day_modes(id) on delete set null,
  shutdown_minute integer not null check (shutdown_minute >= 0 and shutdown_minute < 1440),
  shutdown_completed_at bigint null,
  reflection_note text not null default '',
  updated_at bigint not null,
  deleted_at bigint null,
  unique (user_id, date_key)
);

create table if not exists public.day_blocks (
  id uuid primary key,
  user_id uuid not null default auth.uid(),
  date_key text not null,
  source_mode_block_id uuid null,
  goal_id uuid null references public.goals(id) on delete set null,
  title text not null,
  category text not null,
  start_minute integer not null check (start_minute >= 0 and start_minute < 1440),
  end_minute integer not null check (end_minute > start_minute and end_minute <= 1440),
  status text not null default 'planned',
  actual_minutes integer not null default 0,
  moved_to_date text null,
  is_overtime boolean not null default false,
  friction_tag text null,
  friction_note text not null default '',
  updated_at bigint not null,
  deleted_at bigint null
);

create table if not exists public.habits (
  id uuid primary key,
  user_id uuid not null default auth.uid(),
  title text not null,
  weekly_target_days integer not null default 5 check (weekly_target_days >= 1 and weekly_target_days <= 7),
  sort_order integer not null default 0,
  archived boolean not null default false,
  updated_at bigint not null,
  deleted_at bigint null
);

create table if not exists public.habit_logs (
  id uuid primary key,
  user_id uuid not null default auth.uid(),
  habit_id uuid not null references public.habits(id) on delete cascade,
  date_key text not null,
  completed boolean not null default false,
  updated_at bigint not null,
  deleted_at bigint null,
  unique (user_id, habit_id, date_key)
);

create table if not exists public.kaizen_reviews (
  id uuid primary key,
  user_id uuid not null default auth.uid(),
  week_start_key text not null,
  keep_note text not null default '',
  adjust_note text not null default '',
  completed_at bigint null,
  updated_at bigint not null,
  deleted_at bigint null,
  unique (user_id, week_start_key)
);

-- Lightweight public read-only health table for Cloudflare keepalive cron.
create table if not exists public.app_health (
  id smallint primary key,
  status text not null
);

insert into public.app_health (id, status)
values (1, 'ok')
on conflict (id) do nothing;

-- Composite sync & query indexes.
create index if not exists idx_day_modes_sync on public.day_modes (user_id, updated_at desc);
create index if not exists idx_goals_sync on public.goals (user_id, updated_at desc);
create index if not exists idx_mode_blocks_sync on public.mode_blocks (user_id, updated_at desc);
create index if not exists idx_mode_blocks_mode on public.mode_blocks (mode_id);
create index if not exists idx_goal_milestones_sync on public.goal_milestones (user_id, updated_at desc);
create index if not exists idx_goal_milestones_goal on public.goal_milestones (goal_id);
create index if not exists idx_day_instances_sync on public.day_instances (user_id, updated_at desc);
create index if not exists idx_day_blocks_sync on public.day_blocks (user_id, updated_at desc);
create index if not exists idx_day_blocks_date on public.day_blocks (user_id, date_key);
create index if not exists idx_habits_sync on public.habits (user_id, updated_at desc);
create index if not exists idx_habit_logs_sync on public.habit_logs (user_id, updated_at desc);
create index if not exists idx_habit_logs_date on public.habit_logs (user_id, date_key);
create index if not exists idx_kaizen_reviews_sync on public.kaizen_reviews (user_id, updated_at desc);

-- Enable Row Level Security on every exposed table.
alter table public.day_modes enable row level security;
alter table public.goals enable row level security;
alter table public.mode_blocks enable row level security;
alter table public.goal_milestones enable row level security;
alter table public.day_instances enable row level security;
alter table public.day_blocks enable row level security;
alter table public.habits enable row level security;
alter table public.habit_logs enable row level security;
alter table public.kaizen_reviews enable row level security;
alter table public.app_health enable row level security;

-- Explicit least-privilege table grants.
revoke all on public.day_modes, public.goals, public.mode_blocks, public.goal_milestones,
  public.day_instances, public.day_blocks, public.habits, public.habit_logs,
  public.kaizen_reviews, public.app_health from anon, authenticated;

grant select, insert, update, delete on public.day_modes, public.goals, public.mode_blocks,
  public.goal_milestones, public.day_instances, public.day_blocks, public.habits,
  public.habit_logs, public.kaizen_reviews to authenticated;

grant select on public.app_health to anon, authenticated;

-- Strict per-user RLS policies (TO authenticated + (select auth.uid()) = user_id).
do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'day_modes',
    'goals',
    'mode_blocks',
    'goal_milestones',
    'day_instances',
    'day_blocks',
    'habits',
    'habit_logs',
    'kaizen_reviews'
  ]
  loop
    execute format('drop policy if exists %I_select on public.%I', tbl, tbl);
    execute format(
      'create policy %I_select on public.%I for select to authenticated using ((select auth.uid()) = user_id)',
      tbl, tbl
    );

    execute format('drop policy if exists %I_insert on public.%I', tbl, tbl);
    execute format(
      'create policy %I_insert on public.%I for insert to authenticated with check ((select auth.uid()) = user_id)',
      tbl, tbl
    );

    execute format('drop policy if exists %I_update on public.%I', tbl, tbl);
    execute format(
      'create policy %I_update on public.%I for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id)',
      tbl, tbl
    );

    execute format('drop policy if exists %I_delete on public.%I', tbl, tbl);
    execute format(
      'create policy %I_delete on public.%I for delete to authenticated using ((select auth.uid()) = user_id)',
      tbl, tbl
    );
  end loop;
end
$$;

drop policy if exists app_health_select on public.app_health;
create policy app_health_select on public.app_health
  for select to anon, authenticated
  using (true);
