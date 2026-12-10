-- ============================================================
-- Nucleo OS Detailing · schema 023
-- Plantilla de gasto fijo (alquiler, sueldos, etc.): hasta ahora "fijo" era
-- solo una convención de texto en movimientos_negocio.categoria, cargada a
-- mano todos los meses (eso fue justo lo que pasó con el alquiler de
-- RDETAIL). Esta tabla guarda la plantilla; la generación del gasto de cada
-- mes la hace la API (ver api/gastos-fijos.js), nunca el cliente directo.
--
-- Mismo patrón de RLS que turnos/movimientos_negocio (sql/002): se puede
-- LEER por RLS, pero no hay ninguna policy de insert/update/delete para
-- 'authenticated' — toda escritura pasa por la API con service role.
-- ============================================================

create table if not exists public.gastos_fijos (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid not null references public.clients(id) on delete cascade,
  categoria   text not null,
  monto       numeric(12,2) not null check (monto >= 0),
  dia_mes     smallint not null default 1 check (dia_mes between 1 and 28),
  activo      boolean not null default true,
  created_at  timestamptz default now(),
  updated_at  timestamptz default now()
);
create index if not exists idx_gastos_fijos_client on public.gastos_fijos(client_id);

-- Vínculo opcional: qué gasto fijo generó este movimiento (null si fue
-- cargado a mano, o si la plantilla que lo generó ya se borró).
alter table public.movimientos_negocio
  add column if not exists gasto_fijo_id uuid references public.gastos_fijos(id) on delete set null;
create index if not exists idx_movimientos_gasto_fijo on public.movimientos_negocio(gasto_fijo_id);

alter table public.gastos_fijos enable row level security;

drop policy if exists "admin lee todos los gastos fijos" on public.gastos_fijos;
create policy "admin lee todos los gastos fijos" on public.gastos_fijos
  for select to authenticated using (public.is_admin());
drop policy if exists "cliente lee sus gastos fijos" on public.gastos_fijos;
create policy "cliente lee sus gastos fijos" on public.gastos_fijos
  for select to authenticated using (
    exists (select 1 from public.user_clients uc where uc.client_id = gastos_fijos.client_id and uc.user_id = auth.uid())
  );

notify pgrst, 'reload schema';
