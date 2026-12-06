-- ============================================================
-- Nucleo OS Detailing · schema 001
-- La base multi-cliente: cada cliente ve solo su panel, Núcleo los ve todos.
--
-- Sistema propio, separado de Nucleo OS: no comparte código ni base con él.
-- Se toma prestado el PATRÓN de aislamiento que ya probó Nucleo OS en
-- producción (clients + profiles.role + user_clients + RLS por client_id),
-- reconstruido acá desde cero.
-- ============================================================

create table if not exists public.clients (
  id               uuid primary key default gen_random_uuid(),
  nombre           text not null,
  vertical         text not null default 'detailing',
  zona             text,
  -- cupo del LOCAL, no de un servicio: cuántos vehículos atiende al mismo
  -- tiempo sin importar qué servicio sea cada uno (RDETAIL: 3).
  cupo_simultaneo  integer,
  created_at       timestamptz default now()
);

-- Un perfil por usuario de auth.users. role decide si es equipo de Núcleo
-- (ve todos los clientes) o personal de un cliente (ve solo el suyo).
create table if not exists public.profiles (
  id         uuid primary key references auth.users(id) on delete cascade,
  email      text,
  full_name  text,
  role       text not null default 'client' check (role in ('admin', 'client')),
  created_at timestamptz default now()
);

-- Qué cliente(s) ve cada usuario. Un admin no necesita filas acá: su acceso
-- a todo sale de profiles.role = 'admin', no de esta tabla.
create table if not exists public.user_clients (
  user_id    uuid not null references public.profiles(id) on delete cascade,
  client_id  uuid not null references public.clients(id) on delete cascade,
  created_at timestamptz default now(),
  primary key (user_id, client_id)
);

-- Alta automática de perfil cuando se crea un usuario en auth.users.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  insert into public.profiles (id, email, full_name, role)
  values (new.id, new.email, new.raw_user_meta_data->>'full_name', 'client')
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------- RLS ----------
--
-- is_admin() existe para evitar recursión: una política de "profiles" que
-- hace `select ... from profiles` DENTRO de su propia condición dispara
-- "infinite recursion detected in policy for relation profiles", porque
-- Postgres necesita re-evaluar RLS de profiles para resolver esa subconsulta
-- — y esa evaluación cae en la misma política. SECURITY DEFINER corre la
-- función con el dueño (en Supabase, un rol que no tiene RLS forzada sobre
-- esta tabla), así la subconsulta no vuelve a disparar las políticas.
create or replace function public.is_admin()
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1 from public.profiles where id = auth.uid() and role = 'admin'
  );
$$;

alter table public.clients enable row level security;
alter table public.profiles enable row level security;
alter table public.user_clients enable row level security;

drop policy if exists "admin ve y edita todos los clientes" on public.clients;
create policy "admin ve y edita todos los clientes" on public.clients
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "cliente ve su propio cliente" on public.clients;
create policy "cliente ve su propio cliente" on public.clients
  for select to authenticated using (
    exists (select 1 from public.user_clients uc where uc.client_id = clients.id and uc.user_id = auth.uid())
  );

drop policy if exists "cada uno ve y edita su propio perfil" on public.profiles;
create policy "cada uno ve y edita su propio perfil" on public.profiles
  for select to authenticated using (auth.uid() = id);

drop policy if exists "admin ve todos los perfiles" on public.profiles;
create policy "admin ve todos los perfiles" on public.profiles
  for select to authenticated using (public.is_admin());

drop policy if exists "admin maneja user_clients" on public.user_clients;
create policy "admin maneja user_clients" on public.user_clients
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "cada uno ve sus propias asignaciones" on public.user_clients;
create policy "cada uno ve sus propias asignaciones" on public.user_clients
  for select to authenticated using (user_id = auth.uid());

notify pgrst, 'reload schema';
