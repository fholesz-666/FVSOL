-- Další příkazy pro agenta: odběratelé, sloučení duplicit, předávací balíček, nabídka, založení složky.
alter table public.agent_prikazy drop constraint if exists agent_prikazy_cesta_check;
alter table public.agent_prikazy add constraint agent_prikazy_cesta_check check (cesta in (
  '/api/zakazka','/api/ukol','/api/klient','/api/faktura/nova','/api/faktura/stav','/api/faktura/upominka','/api/posta/kontrola','/api/kontrola',
  '/agent/soubor','/agent/slozka','/agent/ulozit','/agent/kontrola','/agent/obnov',
  '/agent/sloucit','/agent/balicek','/agent/nabidka','/agent/zaloz_slozku'));
