-- ============================================================
-- Nucleo OS Detailing · schema 003
-- Lo que cada cliente le paga a Núcleo. NO es la caja del negocio del
-- cliente (eso es movimientos_negocio, sql/002) — es la otra plata, la de
-- Núcleo. El cliente nunca ve esto: solo admin.
-- ============================================================

create table if not exists public.facturacion_nucleo (
  id               uuid primary key default gen_random_uuid(),
  client_id        uuid not null references public.clients(id) on delete cascade,
  periodo          text not null check (periodo ~ '^\d{4}-\d{2}$'), -- 'YYYY-MM'
  monto            numeric(12,2) not null default 0,
  cobrado_el       date,
  estado           text not null default 'mes1' check (estado in ('mes1', 'mes2_evaluacion', 'mes2_sin_cargo', 'mes2_cobro', 'normal')),
  -- snapshot de las 3 condiciones del mes anterior al momento de evaluar,
  -- para no recalcular distinto si los datos de pauta cambian después.
  condiciones      jsonb not null default '{}'::jsonb,
  decidido_por     uuid references public.profiles(id) on delete set null,
  decidido_en      timestamptz,
  created_at       timestamptz default now(),
  unique (client_id, periodo)
);
create index if not exists idx_facturacion_client_periodo on public.facturacion_nucleo(client_id, periodo desc);

alter table public.facturacion_nucleo enable row level security;

drop policy if exists "solo admin ve y maneja facturacion_nucleo" on public.facturacion_nucleo;
create policy "solo admin ve y maneja facturacion_nucleo" on public.facturacion_nucleo
  for all to authenticated using (
    exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'admin')
  ) with check (
    exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'admin')
  );

notify pgrst, 'reload schema';
