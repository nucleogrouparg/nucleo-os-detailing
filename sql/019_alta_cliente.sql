-- ============================================================
-- Nucleo OS Detailing · schema 019
-- Hasta ahora, dar de alta un cliente era cargar todo a mano en Supabase
-- (el propio System → Clientes lo decía: "insertá uno en la tabla clients").
-- Esto suma lo que le falta a `clients` para un alta completa desde la UI,
-- más una tabla para accesos internos (mail corporativo, Facebook,
-- Instagram) que el equipo de Núcleo necesita guardar para operar la
-- cuenta del cliente.
--
-- Las contraseñas NUNCA se guardan en texto plano acá: viajan ya cifradas
-- desde la API (api/_lib/credenciales.js, AES-256-GCM con CREDENCIALES_KEY).
-- Por eso client_credenciales tiene RLS habilitada pero CERO políticas:
-- ni siquiera admin la lee por PostgREST directo, todo pasa por la API
-- con service role — igual que ya hace api/invitar-usuario.js.
-- ============================================================

alter table public.clients
  add column if not exists telefono_contacto text,
  add column if not exists persona_contacto text,
  add column if not exists direccion text,
  add column if not exists horario_atencion text,
  add column if not exists logo_url text,
  add column if not exists perfil_anthropic_creado boolean not null default false;

-- Estado del trámite de socio de Meta Business Manager para este cliente
-- (sin iniciar / pendiente / aprobado, texto libre — no hay un enum fijo
-- porque el proceso lo maneja Meta, no nosotros).
alter table public.pauta_config
  add column if not exists meta_socio_estado text;

create table if not exists public.client_credenciales (
  id               uuid primary key default gen_random_uuid(),
  client_id        uuid not null references public.clients(id) on delete cascade,
  servicio         text not null check (servicio in ('facebook', 'instagram', 'mail_corporativo')),
  usuario          text,
  password_cifrada text,
  created_at       timestamptz default now(),
  updated_at       timestamptz default now(),
  unique (client_id, servicio)
);
create index if not exists idx_client_credenciales_client on public.client_credenciales(client_id);

alter table public.client_credenciales enable row level security;
-- Sin ninguna policy a propósito: nadie lee/escribe esto vía PostgREST con
-- su propio JWT, ni admin. Solo la API (service role) la toca.

notify pgrst, 'reload schema';
