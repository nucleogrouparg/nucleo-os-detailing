-- ============================================================
-- Nucleo OS Detailing · schema 008
-- La otra mitad de la caja de Núcleo: facturacion_nucleo (sql/003) ya
-- guarda lo que cada cliente te paga; acá va lo que VOS gastás (pauta que
-- pagaste por un cliente, herramientas, lo que sea) — nunca la caja del
-- negocio del cliente (esa es movimientos_negocio, sql/002). Solo admin.
--
-- client_id es opcional: un gasto puede ser de un cliente puntual (ads
-- pagados por él) o general tuyo (sin cliente asociado).
-- ============================================================

create table if not exists public.gastos_nucleo (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid references public.clients(id) on delete set null,
  monto       numeric(12,2) not null check (monto >= 0),
  categoria   text,
  descripcion text,
  fecha       date not null default current_date,
  created_at  timestamptz default now()
);
create index if not exists idx_gastos_nucleo_fecha on public.gastos_nucleo(fecha);

alter table public.gastos_nucleo enable row level security;

drop policy if exists "solo admin ve y maneja gastos_nucleo" on public.gastos_nucleo;
create policy "solo admin ve y maneja gastos_nucleo" on public.gastos_nucleo
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

notify pgrst, 'reload schema';
