-- Kaizen Flow v4: SMART goals (deadline + completed_at, drop goal_milestones),
-- muted color palette on block_templates / mode_blocks / day_blocks,
-- and "time block" terminology in guard trigger error messages.

-- 1) Drop unused goal_milestones table and obsolete goals.has_milestones flag.
drop table if exists public.goal_milestones cascade;

alter table public.goals
  drop column if exists has_milestones;

-- 2) Add SMART deadline and separate completion timestamp on goals.
alter table public.goals
  add column if not exists target_date text null,
  add column if not exists completed_at bigint null;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'goals_target_date_format'
      and conrelid = 'public.goals'::regclass
  ) then
    alter table public.goals
      add constraint goals_target_date_format
      check (target_date is null or target_date ~ '^\d{4}-\d{2}-\d{2}$');
  end if;
end
$$;

-- 3) Add closed muted color palette key to block_templates, mode_blocks, and day_blocks.
alter table public.block_templates
  add column if not exists color text not null default 'default';

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'block_templates_color_check'
      and conrelid = 'public.block_templates'::regclass
  ) then
    alter table public.block_templates
      add constraint block_templates_color_check
      check (color in ('default', 'obsidian', 'slate', 'stone', 'steel', 'sage', 'sand'));
  end if;
end
$$;

alter table public.mode_blocks
  add column if not exists color text not null default 'default';

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'mode_blocks_color_check'
      and conrelid = 'public.mode_blocks'::regclass
  ) then
    alter table public.mode_blocks
      add constraint mode_blocks_color_check
      check (color in ('default', 'obsidian', 'slate', 'stone', 'steel', 'sage', 'sand'));
  end if;
end
$$;

alter table public.day_blocks
  add column if not exists color text not null default 'default';

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'day_blocks_color_check'
      and conrelid = 'public.day_blocks'::regclass
  ) then
    alter table public.day_blocks
      add constraint day_blocks_color_check
      check (color in ('default', 'obsidian', 'slate', 'stone', 'steel', 'sage', 'sand'));
  end if;
end
$$;

-- 4) Align guard trigger error wording from "activity" to "time block".
create or replace function public.kaizen_prevent_used_template_delete()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if (
    TG_OP = 'DELETE'
    or (TG_OP = 'UPDATE' and old.deleted_at is null and new.deleted_at is not null)
  ) then
    if exists (
      select 1
      from public.mode_blocks mb
      where mb.template_id = old.id
        and mb.deleted_at is null
    ) then
      raise exception 'Cannot delete time block template % while day modes still reference it', old.id
        using errcode = '23503';
    end if;
  end if;

  if TG_OP = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

create or replace function public.kaizen_prevent_used_area_delete()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if (
    TG_OP = 'DELETE'
    or (TG_OP = 'UPDATE' and old.deleted_at is null and new.deleted_at is not null)
  ) then
    if exists (
      select 1
      from public.goals g
      where g.area_id = old.id
        and g.deleted_at is null
    ) or exists (
      select 1
      from public.block_templates bt
      where bt.area_id = old.id
        and bt.deleted_at is null
    ) then
      raise exception 'Cannot delete goal area % while goals or time blocks still reference it', old.id
        using errcode = '23503';
    end if;
  end if;

  if TG_OP = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;
