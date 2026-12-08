-- ============================================================
-- Nucleo OS Detailing · schema 013
-- Pestaña Clientes → Seguimientos: el aviso de "pedir reseña" después de un
-- trabajo se genera solo (turno completado + pagado, en los últimos días),
-- nunca se guarda como aviso en sí — lo único que hay que recordar es
-- cuáles ya se tocaron, para no mostrarlos de nuevo. Un turno, un estado.
--
-- El cliente mismo usa esto desde su panel (no solo Núcleo), por eso la
-- política de escritura es para el cliente dueño del turno, no solo admin.
-- ============================================================

create table if not exists public.turno_seguimiento (
  turno_id      uuid primary key references public.turnos(id) on delete cascade,
  client_id     uuid not null references public.clients(id) on delete cascade,
  estado        text not null default 'hecho' check (estado in ('hecho', 'pospuesto')),
  posponer_hasta date,
  created_at    timestamptz default now()
);
create index if not exists idx_turno_seguimiento_client on public.turno_seguimiento(client_id);

alter table public.turno_seguimiento enable row level security;

drop policy if exists "admin maneja turno_seguimiento" on public.turno_seguimiento;
create policy "admin maneja turno_seguimiento" on public.turno_seguimiento
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "cliente maneja su turno_seguimiento" on public.turno_seguimiento;
create policy "cliente maneja su turno_seguimiento" on public.turno_seguimiento
  for all to authenticated
  using (exists (select 1 from public.user_clients uc where uc.client_id = turno_seguimiento.client_id and uc.user_id = auth.uid()))
  with check (exists (select 1 from public.user_clients uc where uc.client_id = turno_seguimiento.client_id and uc.user_id = auth.uid()));

notify pgrst, 'reload schema';
