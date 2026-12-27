-- Kaizen Flow v5: persistent ordering (`sort_order`) for SMART goals
-- so user-chosen priority order syncs cleanly across devices and drives Today/Kaizen.

alter table public.goals
  add column if not exists sort_order integer not null default 0;

create index if not exists idx_goals_user_sort
  on public.goals (user_id, sort_order asc);

-- Backfill dense 0..N-1 order per user for existing rows when all active goals are still at 0.
with ranked as (
  select
    id,
    (row_number() over (partition by user_id order by updated_at asc, id asc) - 1)::integer as seq
  from public.goals
  where deleted_at is null
)
update public.goals g
set sort_order = r.seq
from ranked r
where g.id = r.id
  and not exists (
    select 1
    from public.goals g2
    where g2.user_id = g.user_id
      and g2.deleted_at is null
      and g2.sort_order <> 0
  );
