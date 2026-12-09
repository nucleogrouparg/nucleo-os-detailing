-- ============================================================
-- Nucleo OS Detailing · schema 017
-- Matriz de permisos por sección (Ver / Acciones) para un usuario de un
-- cliente puntual. Movimientos/Calendario/Precios/Pauta/Alertas ya la
-- chequean de verdad (requireClientSectionAccess en api/_lib/db.js).
-- Resumen/Métricas/Clientes todavía no: esas pantallas leen directo de
-- Supabase por RLS (profiles.role + user_clients), falta extender esas
-- políticas para que miren esta tabla también.
-- ============================================================

create table if not exists public.user_client_permisos (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references public.profiles(id) on delete cascade,
  client_id  uuid not null references public.clients(id) on delete cascade,
  seccion    text not null check (seccion in (
    'resumen', 'movimientos', 'calendario', 'clientes', 'metricas', 'precios', 'pauta', 'alertas', 'configuracion'
  )),
  ver        boolean not null default true,
  acciones   boolean not null default true,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  unique (user_id, client_id, seccion)
);
create index if not exists idx_user_client_permisos_user_client on public.user_client_permisos(user_id, client_id);

alter table public.user_client_permisos enable row level security;

-- Solo admin edita la matriz (es quien asigna usuarios a clientes hoy).
drop policy if exists "admin maneja user_client_permisos" on public.user_client_permisos;
create policy "admin maneja user_client_permisos" on public.user_client_permisos
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- El usuario puede leer su propia matriz (sin uso todavía, pero no hay
-- motivo para que no la vea).
drop policy if exists "usuario lee su user_client_permisos" on public.user_client_permisos;
create policy "usuario lee su user_client_permisos" on public.user_client_permisos
  for select to authenticated using (user_id = auth.uid());

notify pgrst, 'reload schema';
