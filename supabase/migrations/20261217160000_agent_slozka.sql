-- Procházení složky zakázky z administrace (jen čtení).
alter table public.agent_prikazy drop constraint if exists agent_prikazy_cesta_check;
alter table public.agent_prikazy add constraint agent_prikazy_cesta_check check (cesta in (
  '/api/zakazka','/api/ukol','/api/faktura/nova','/api/faktura/stav','/api/faktura/upominka','/api/posta/kontrola','/api/kontrola',
  '/agent/soubor','/agent/slozka','/agent/ulozit','/agent/kontrola','/agent/obnov'));
