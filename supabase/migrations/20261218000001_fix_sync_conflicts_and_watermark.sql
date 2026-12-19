-- Fix cross-device sync conflicts, server-side LWW protection, and monotonic pull cursor.

create sequence if not exists public.sync_seq as bigint;
grant usage, select on sequence public.sync_seq to authenticated;

alter table public.day_modes
  add column if not exists sync_seq bigint not null default nextval('public.sync_seq');
alter table public.goals
  add column if not exists sync_seq bigint not null default nextval('public.sync_seq');
alter table public.mode_blocks
  add column if not exists sync_seq bigint not null default nextval('public.sync_seq');
alter table public.goal_milestones
  add column if not exists sync_seq bigint not null default nextval('public.sync_seq');
alter table public.day_instances
  add column if not exists sync_seq bigint not null default nextval('public.sync_seq');
alter table public.day_blocks
  add column if not exists sync_seq bigint not null default nextval('public.sync_seq');
alter table public.habits
  add column if not exists sync_seq bigint not null default nextval('public.sync_seq');
alter table public.habit_logs
  add column if not exists sync_seq bigint not null default nextval('public.sync_seq');
alter table public.kaizen_reviews
  add column if not exists sync_seq bigint not null default nextval('public.sync_seq');

create index if not exists idx_day_modes_sync_seq on public.day_modes (user_id, sync_seq asc);
create index if not exists idx_goals_sync_seq on public.goals (user_id, sync_seq asc);
create index if not exists idx_mode_blocks_sync_seq on public.mode_blocks (user_id, sync_seq asc);
create index if not exists idx_goal_milestones_sync_seq on public.goal_milestones (user_id, sync_seq asc);
create index if not exists idx_day_instances_sync_seq on public.day_instances (user_id, sync_seq asc);
create index if not exists idx_day_blocks_sync_seq on public.day_blocks (user_id, sync_seq asc);
create index if not exists idx_habits_sync_seq on public.habits (user_id, sync_seq asc);
create index if not exists idx_habit_logs_sync_seq on public.habit_logs (user_id, sync_seq asc);
create index if not exists idx_kaizen_reviews_sync_seq on public.kaizen_reviews (user_id, sync_seq asc);

-- SECURITY INVOKER keeps per-user RLS policies active on every write.
create or replace function public.kaizen_sync_before_write()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if TG_OP = 'UPDATE' then
    -- Server-side LWW guard: silently skip stale offline overwrites and prevent updated_at regression.
    if new.updated_at < old.updated_at then
      return null;
    end if;

    -- Preserve canonical primary keys on composite natural-key tables.
    if TG_TABLE_NAME in ('day_instances', 'habit_logs', 'kaizen_reviews') then
      new.id := old.id;
    end if;
  end if;

  -- Serialize sync_seq assignment per user until commit so concurrent writes commit in sequence order.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(new.user_id::text, 947311::bigint)
  );
  new.sync_seq := pg_catalog.nextval('public.sync_seq'::pg_catalog.regclass);
  return new;
end;
$$;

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
    execute format('alter table public.%I alter column sync_seq drop default', tbl);
    execute format('drop trigger if exists %I_sync_before_write on public.%I', tbl, tbl);
    execute format(
      'create trigger %I_sync_before_write before insert or update on public.%I for each row execute function public.kaizen_sync_before_write()',
      tbl, tbl
    );
  end loop;
end
$$;
