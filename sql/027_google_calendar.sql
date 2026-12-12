-- ============================================================
-- Nucleo OS Detailing · schema 027
-- Espejo de turnos en el Google Calendar propio de cada cliente
-- (nucleo -> Calendar, un solo sentido). Cada cliente conecta SU cuenta
-- de Google con OAuth; el refresh_token vive solo acá, nunca viaja al
-- frontend (api/google-calendar.js devuelve conectado/email, no el token).
-- ============================================================

create table if not exists public.client_google_calendar (
  client_id     uuid primary key references public.clients(id) on delete cascade,
  refresh_token text not null,
  calendar_id   text not null,
  email         text,
  activo        boolean not null default true,
  created_at    timestamptz default now(),
  updated_at    timestamptz default now()
);

alter table public.client_google_calendar enable row level security;

-- Sin política de "cliente lee su propia fila": el refresh_token es un
-- secreto equivalente a una contraseña, nunca se expone por PostgREST
-- directo. El estado que ve el cliente sale de api/google-calendar.js,
-- que usa la service key y sanitiza la respuesta.
drop policy if exists "admin maneja client_google_calendar" on public.client_google_calendar;
create policy "admin maneja client_google_calendar" on public.client_google_calendar
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- Id del evento espejo en Google Calendar, para poder editarlo/borrarlo
-- después sin tener que buscarlo por fecha/nombre.
alter table public.turnos add column if not exists google_event_id text;

notify pgrst, 'reload schema';
