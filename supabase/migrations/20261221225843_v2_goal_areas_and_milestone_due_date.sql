-- Kaizen Flow v2: user-managed goal areas (with soft-delete referential guard)
-- and optional tentative due dates on goal milestones.

create table if not exists public.goal_areas (
  id uuid primary key,
  user_id uuid not null default auth.uid(),
  name text not null check (length(btrim(name)) > 0),
  sort_order integer not null default 0,
  updated_at bigint not null,
  deleted_at bigint null,
  sync_seq bigint not null
);

create index if not exists idx_goal_areas_sync_seq
  on public.goal_areas (user_id, sync_seq asc);

create index if not exists idx_goal_areas_user_sort
  on public.goal_areas (user_id, sort_order asc);

drop trigger if exists goal_areas_sync_before_write on public.goal_areas;
create trigger goal_areas_sync_before_write
  before insert or update on public.goal_areas
  for each row execute function public.kaizen_sync_before_write();

alter table public.goal_areas enable row level security;

revoke all on public.goal_areas from anon, authenticated;
grant select, insert, update, delete on public.goal_areas to authenticated;

drop policy if exists goal_areas_select on public.goal_areas;
create policy goal_areas_select on public.goal_areas
  for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists goal_areas_insert on public.goal_areas;
create policy goal_areas_insert on public.goal_areas
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists goal_areas_update on public.goal_areas;
create policy goal_areas_update on public.goal_areas
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists goal_areas_delete on public.goal_areas;
create policy goal_areas_delete on public.goal_areas
  for delete to authenticated
  using ((select auth.uid()) = user_id);

-- Add nullable FK column first so existing rows can be backfilled safely.
alter table public.goals
  add column if not exists area_id uuid null references public.goal_areas(id) on delete restrict;

create index if not exists idx_goals_area_id
  on public.goals (area_id);

-- Backfill starter goal_areas for every existing user and link existing goals.
do $$
declare
  u record;
  g record;
  default_names text[] := array['Work', 'Study', 'Exercise', 'Personal'];
  area_name text;
  area_idx integer;
  resolved_area_id uuid;
  ts bigint := (extract(epoch from now()) * 1000)::bigint;
begin
  for u in
    select distinct user_id from public.goals
    union
    select distinct user_id from public.day_modes
  loop
    for area_idx in 1..array_length(default_names, 1) loop
      area_name := default_names[area_idx];
      if not exists (
        select 1 from public.goal_areas ga
        where ga.user_id = u.user_id
          and ga.deleted_at is null
          and lower(btrim(ga.name)) = lower(area_name)
      ) then
        insert into public.goal_areas (id, user_id, name, sort_order, updated_at, deleted_at)
        values (gen_random_uuid(), u.user_id, area_name, area_idx - 1, ts, null);
      end if;
    end loop;
  end loop;

  for g in
    select id, user_id, area, updated_at
    from public.goals
    where area_id is null
  loop
    area_name := case lower(btrim(coalesce(g.area, '')))
      when 'work' then 'Work'
      when 'study' then 'Study'
      when 'exercise' then 'Exercise'
      when 'personal' then 'Personal'
      when '' then 'Personal'
      else btrim(g.area)
    end;

    select ga.id into resolved_area_id
    from public.goal_areas ga
    where ga.user_id = g.user_id
      and ga.deleted_at is null
      and lower(btrim(ga.name)) = lower(area_name)
    order by ga.sort_order asc
    limit 1;

    if resolved_area_id is null then
      resolved_area_id := gen_random_uuid();
      insert into public.goal_areas (id, user_id, name, sort_order, updated_at, deleted_at)
      values (
        resolved_area_id,
        g.user_id,
        area_name,
        coalesce((select max(sort_order) + 1 from public.goal_areas where user_id = g.user_id), 0),
        greatest(g.updated_at, ts),
        null
      );
    end if;

    update public.goals
    set area_id = resolved_area_id
    where id = g.id;
  end loop;
end
$$;

alter table public.goals
  alter column area_id set not null;

-- Prevent deleting or soft-deleting a goal area referenced by any non-deleted goal (active or archived).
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
    ) then
      raise exception 'Cannot delete goal area % while goals still reference it', old.id
        using errcode = '23503';
    end if;
  end if;

  if TG_OP = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

-- Named with `_z_` so `goal_areas_sync_before_write` runs first (LWW skips stale soft-deletes before FK check).
drop trigger if exists goal_areas_prevent_used_delete on public.goal_areas;
drop trigger if exists goal_areas_z_prevent_used_delete on public.goal_areas;
create trigger goal_areas_z_prevent_used_delete
  before update or delete on public.goal_areas
  for each row execute function public.kaizen_prevent_used_area_delete();

-- Optional tentative due date on goal milestones (ISO YYYY-MM-DD).
alter table public.goal_milestones
  add column if not exists due_date text null
    check (due_date is null or due_date ~ '^\d{4}-\d{2}-\d{2}$');
