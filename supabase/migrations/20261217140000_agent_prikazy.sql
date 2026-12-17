-- Příkazy z administrace pro agenta na PC (stav zakázky, nová zakázka, faktury, úkoly).
-- Staff smí příkaz jen založit a číst; provádí a uzavírá je agent (secret key). Povolené cesty hlídá i agent.
create table if not exists public.agent_prikazy (
  id         bigint generated always as identity primary key,
  cesta      text not null check (cesta in ('/api/zakazka','/api/ukol','/api/faktura/nova','/api/faktura/stav',
                                            '/api/faktura/upominka','/api/posta/kontrola','/api/kontrola')),
  data       jsonb not null default '{}'::jsonb check (pg_column_size(data) < 20000),
  popis      text check (char_length(popis) <= 300),
  stav       text not null default 'ceka' check (stav in ('ceka','hotovo','chyba')),
  vysledek   jsonb,
  kdo        text not null default public.my_email(),
  vytvoreno  timestamptz not null default now(),
  vyrizeno   timestamptz
);
create index if not exists agent_prikazy_ceka on public.agent_prikazy (id) where stav = 'ceka';
alter table public.agent_prikazy enable row level security;
revoke all on table public.agent_prikazy from anon, authenticated;
grant select on table public.agent_prikazy to authenticated;
grant insert (cesta, data, popis) on table public.agent_prikazy to authenticated;
drop policy if exists agent_prikazy_staff_select on public.agent_prikazy;
create policy agent_prikazy_staff_select on public.agent_prikazy for select to authenticated using (public.is_staff());
drop policy if exists agent_prikazy_staff_insert on public.agent_prikazy;
create policy agent_prikazy_staff_insert on public.agent_prikazy for insert to authenticated
  with check (public.is_staff() and stav = 'ceka' and kdo = public.my_email());
