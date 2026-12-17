-- Nepřihlášený (anon) klient nemá k tabulkám CRM žádný přístup (RLS ho stejně nepouštěla – pojistka navíc).
revoke all on table public.jobs, public.staff, public.workspace_members, public.workspaces from anon;
