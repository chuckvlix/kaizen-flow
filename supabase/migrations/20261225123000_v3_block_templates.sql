-- Kaizen Flow v3: reusable activity catalog (`block_templates`) linked to `goal_areas`
-- and `mode_blocks.template_id`, with soft-delete referential guards.

create table if not exists public.block_templates (
  id uuid primary key,
  user_id uuid not null default auth.uid(),
  title text not null check (length(btrim(title)) > 0),
  area_id uuid not null references public.goal_areas(id) on delete restrict,
  is_rest boolean not null default false,
  goal_id uuid null references public.goals(id) on delete set null,
  sort_order integer not null default 0,
  updated_at bigint not null,
  deleted_at bigint null,
  sync_seq bigint not null
);

create index if not exists idx_block_templates_sync_seq
  on public.block_templates (user_id, sync_seq asc);

create index if not exists idx_block_templates_user_sort
  on public.block_templates (user_id, sort_order asc);

create index if not exists idx_block_templates_area_id
  on public.block_templates (area_id);

create index if not exists idx_block_templates_goal_id
  on public.block_templates (goal_id);

drop trigger if exists block_templates_sync_before_write on public.block_templates;
create trigger block_templates_sync_before_write
  before insert or update on public.block_templates
  for each row execute function public.kaizen_sync_before_write();

alter table public.block_templates enable row level security;

revoke all on public.block_templates from anon, authenticated;
grant select, insert, update, delete on public.block_templates to authenticated;

drop policy if exists block_templates_select on public.block_templates;
create policy block_templates_select on public.block_templates
  for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists block_templates_insert on public.block_templates;
create policy block_templates_insert on public.block_templates
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists block_templates_update on public.block_templates;
create policy block_templates_update on public.block_templates
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists block_templates_delete on public.block_templates;
create policy block_templates_delete on public.block_templates
  for delete to authenticated
  using ((select auth.uid()) = user_id);

-- Link mode_blocks rows to their reusable catalog activity.
alter table public.mode_blocks
  add column if not exists template_id uuid null references public.block_templates(id) on delete restrict;

create index if not exists idx_mode_blocks_template_id
  on public.mode_blocks (template_id);

-- Backfill reusable block_templates for existing active mode_blocks rows.
do $$
declare
  mb record;
  target_area_name text;
  resolved_area_id uuid;
  resolved_template_id uuid;
  is_rest_flag boolean;
  ts bigint := (extract(epoch from now()) * 1000)::bigint;
begin
  for mb in
    select id, user_id, title, category, goal_id, updated_at
    from public.mode_blocks
    where deleted_at is null
      and template_id is null
    order by sort_order asc, updated_at asc
  loop
    is_rest_flag := (mb.category = 'rest');
    resolved_area_id := null;

    if mb.goal_id is not null then
      select g.area_id into resolved_area_id
      from public.goals g
      where g.id = mb.goal_id
        and g.deleted_at is null
      limit 1;
    end if;

    if resolved_area_id is null then
      target_area_name := case mb.category
        when 'deep_work' then 'Work'
        when 'study' then 'Study'
        when 'exercise' then 'Exercise'
        else 'Personal'
      end;

      select ga.id into resolved_area_id
      from public.goal_areas ga
      where ga.user_id = mb.user_id
        and ga.deleted_at is null
        and lower(btrim(ga.name)) = lower(target_area_name)
      order by ga.sort_order asc
      limit 1;

      if resolved_area_id is null then
        select ga.id into resolved_area_id
        from public.goal_areas ga
        where ga.user_id = mb.user_id
          and ga.deleted_at is null
        order by ga.sort_order asc
        limit 1;
      end if;

      if resolved_area_id is null then
        resolved_area_id := gen_random_uuid();
        insert into public.goal_areas (id, user_id, name, sort_order, updated_at, deleted_at)
        values (resolved_area_id, mb.user_id, target_area_name, 0, greatest(mb.updated_at, ts), null);
      end if;
    end if;

    select bt.id into resolved_template_id
    from public.block_templates bt
    where bt.user_id = mb.user_id
      and bt.deleted_at is null
      and lower(btrim(bt.title)) = lower(coalesce(nullif(btrim(mb.title), ''), 'Activity'))
      and bt.area_id = resolved_area_id
      and bt.is_rest = is_rest_flag
      and coalesce(bt.goal_id::text, '') = coalesce(mb.goal_id::text, '')
    order by bt.sort_order asc
    limit 1;

    if resolved_template_id is null then
      resolved_template_id := gen_random_uuid();
      insert into public.block_templates (id, user_id, title, area_id, is_rest, goal_id, sort_order, updated_at, deleted_at)
      values (
        resolved_template_id,
        mb.user_id,
        coalesce(nullif(btrim(mb.title), ''), 'Activity'),
        resolved_area_id,
        is_rest_flag,
        mb.goal_id,
        coalesce((select max(sort_order) + 1 from public.block_templates where user_id = mb.user_id), 0),
        greatest(mb.updated_at, ts),
        null
      );
    end if;

    update public.mode_blocks
    set template_id = resolved_template_id
    where id = mb.id;
  end loop;
end
$$;

-- Prevent deleting or soft-deleting a block template referenced by any active mode_block.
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
      raise exception 'Cannot delete activity template % while day modes still reference it', old.id
        using errcode = '23503';
    end if;
  end if;

  if TG_OP = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

drop trigger if exists block_templates_z_prevent_used_delete on public.block_templates;
create trigger block_templates_z_prevent_used_delete
  before update or delete on public.block_templates
  for each row execute function public.kaizen_prevent_used_template_delete();

-- Extend goal area delete guard to also block areas referenced by active block_templates.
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
      raise exception 'Cannot delete goal area % while goals or activities still reference it', old.id
        using errcode = '23503';
    end if;
  end if;

  if TG_OP = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;
