-- Přehled z agenta na PC (zakázky, fakturace, obsah složek). Zapisuje jen agent (secret key), čte jen staff.
create table if not exists public.agent_snapshot (
  id         smallint primary key default 1 check (id = 1),
  data       jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.agent_snapshot enable row level security;
revoke all on table public.agent_snapshot from anon;
grant select on table public.agent_snapshot to authenticated;
drop policy if exists agent_snapshot_staff_select on public.agent_snapshot;
create policy agent_snapshot_staff_select on public.agent_snapshot for select to authenticated using (public.is_staff());
revoke all on table public.agent_snapshot from authenticated;
grant select on table public.agent_snapshot to authenticated;
