-- Soubory z PC do administrace (náhled PDF z mobilu) a opravené verze zpátky na PC.
-- nahledy/  – zapisuje agent (secret key), staff čte přes podepsaný odkaz
-- nahrane/  – staff nahraje opravenou verzi, agent ji stáhne a uloží vedle originálu (nic nepřepisuje)
alter table public.agent_prikazy drop constraint if exists agent_prikazy_cesta_check;
alter table public.agent_prikazy add constraint agent_prikazy_cesta_check check (cesta in (
  '/api/zakazka','/api/ukol','/api/faktura/nova','/api/faktura/stav','/api/faktura/upominka','/api/posta/kontrola','/api/kontrola',
  '/agent/soubor','/agent/ulozit','/agent/kontrola','/agent/obnov'));

insert into storage.buckets (id, name, public, file_size_limit)
values ('agent-soubory', 'agent-soubory', false, 52428800)
on conflict (id) do update set public = false, file_size_limit = 52428800;

drop policy if exists agent_soubory_staff_read on storage.objects;
create policy agent_soubory_staff_read on storage.objects for select to authenticated
  using (bucket_id = 'agent-soubory' and public.is_staff());
drop policy if exists agent_soubory_staff_upload on storage.objects;
create policy agent_soubory_staff_upload on storage.objects for insert to authenticated
  with check (bucket_id = 'agent-soubory' and public.is_staff() and (storage.foldername(name))[1] = 'nahrane');
