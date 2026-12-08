-- ============================================================
-- Nucleo OS Detailing · schema 012
-- Para la pestaña Números: "cubrís tus costos fijos" necesita un objetivo
-- mensual de gastos fijos + sueldos, puesto por el propio cliente (no es
-- algo que el sistema pueda calcular solo). El cliente ya puede LEER su
-- fila de clients — esto le suma poder editar ese único número.
-- ============================================================

alter table public.clients add column if not exists costos_fijos_mensuales numeric(12,2);

drop policy if exists "cliente edita su costos_fijos_mensuales" on public.clients;
create policy "cliente edita su costos_fijos_mensuales" on public.clients
  for update to authenticated
  using (exists (select 1 from public.user_clients uc where uc.client_id = clients.id and uc.user_id = auth.uid()))
  with check (exists (select 1 from public.user_clients uc where uc.client_id = clients.id and uc.user_id = auth.uid()));

notify pgrst, 'reload schema';
