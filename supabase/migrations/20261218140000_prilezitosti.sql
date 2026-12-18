-- Příležitosti: veřejné zakázky (Hlídač státu) a poptávky/inzeráty, kde se hledá externí projektant.
-- Zapisuje agent na PC (secret key, mimo RLS); administrace jen čte a mění stav/poznámku.
create table if not exists public.prilezitosti (
  id text primary key,                 -- 'vz:<guid Hlídače>' nebo 'web:<hash url>'
  zdroj text not null check (zdroj in ('vz','web')),
  typ text,                            -- fve | lps | dsps | elektro | jine
  nazev text not null,
  zadavatel text,
  misto text,
  hodnota numeric,                     -- předpokládaná hodnota bez DPH (Kč), když je známá
  lhuta timestamptz,                   -- lhůta pro podání nabídky
  url text,                            -- odkaz na zakázku / inzerát
  zdroj_url text,                      -- odkaz na záznam v Hlídači státu (uvedení zdroje)
  shrnuti text,
  pozadavky jsonb not null default '[]'::jsonb,
  co_poslat jsonb not null default '[]'::jsonb,
  kam text,
  dokumenty jsonb not null default '[]'::jsonb,
  vhodnost int,                        -- 1–5 podle agenta
  stav text not null default 'nova' check (stav in ('nova','zajem','odeslano','nezajem')),
  poznamka text,
  nalezeno timestamptz not null default now(),
  zmeneno timestamptz not null default now()
);
create index if not exists prilezitosti_nalezeno_idx on public.prilezitosti (nalezeno desc);

alter table public.prilezitosti enable row level security;
drop policy if exists prilezitosti_staff_select on public.prilezitosti;
create policy prilezitosti_staff_select on public.prilezitosti for select to authenticated using (public.is_staff());
drop policy if exists prilezitosti_staff_update on public.prilezitosti;
create policy prilezitosti_staff_update on public.prilezitosti for update to authenticated using (public.is_staff()) with check (public.is_staff());

-- staff smí měnit jen stav a poznámku
revoke update on public.prilezitosti from authenticated;
revoke insert, delete on public.prilezitosti from authenticated, anon;
revoke all on public.prilezitosti from anon;
grant select on public.prilezitosti to authenticated;
grant update (stav, poznamka, zmeneno) on public.prilezitosti to authenticated;

-- příkaz „zkontrolovat teď“ z administrace
alter table public.agent_prikazy drop constraint if exists agent_prikazy_cesta_check;
alter table public.agent_prikazy add constraint agent_prikazy_cesta_check check (cesta in (
  '/api/zakazka','/api/ukol','/api/klient','/api/faktura/nova','/api/faktura/stav','/api/faktura/upominka','/api/posta/kontrola','/api/kontrola',
  '/agent/soubor','/agent/slozka','/agent/ulozit','/agent/kontrola','/agent/obnov',
  '/agent/sloucit','/agent/balicek','/agent/nabidka','/agent/zaloz_slozku','/agent/pripominky','/agent/prilezitosti'));
