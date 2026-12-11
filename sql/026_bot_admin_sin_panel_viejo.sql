-- ============================================================
-- Nucleo OS Detailing · schema 026
-- Lo mínimo que necesita el Bot Admin de rdetail-bot (WhatsApp) para dejar
-- de depender del panel viejo (rdetail-panel, Netlify + Sheets, un solo
-- cliente): el "puente" para corregir/borrar citando un mensaje, las
-- propuestas de match ambiguo, y el aviso de "sin crédito de IA".
--
-- Explícitamente afuera: espejo en Google Calendar y CRM de charla de
-- WhatsApp (wa_conversations/wa_pendientes) — se sacan, no se migran.
-- ============================================================

-- El "puente" vivía en una tabla aparte del lado viejo (turnos_nucleo_bridge
-- / movimientos_nucleo_bridge) porque esas filas no tenían dónde guardar el
-- id del mensaje del bot. Acá el dato vive directo en el propio registro:
-- corregir/borrar hacen un solo lookup (lo que ya se trae por rango de
-- fechas, filtrado por wa_eco_msg_id) en vez de dos.
alter table public.turnos
  add column if not exists wa_msg_id text,
  add column if not exists wa_eco_msg_id text;

alter table public.movimientos_negocio
  add column if not exists wa_msg_id text,
  add column if not exists wa_eco_msg_id text;

-- Reemplaza wa_propuestas: cuando el Bot Admin no está seguro a qué
-- turno/pago se refiere un mensaje (ej. "cancelá el de Juan" con dos
-- Juanes), ofrece opciones y guarda cuál propuso para resolver la
-- respuesta siguiente. Vence sola a las 24h (el código que la lee ya
-- filtra por eso, no hace falta un cron de limpieza ni un índice de TTL).
create table if not exists public.bot_propuestas (
  id         text primary key, -- el msgId del mensaje del bot que propuso
  client_id  uuid not null references public.clients(id) on delete cascade,
  texto      text not null,
  resuelta   boolean not null default false,
  ts         timestamptz not null default now()
);

alter table public.bot_propuestas enable row level security;
create policy bot_propuestas_service_role on public.bot_propuestas
  for all to service_role using (true) with check (true);

-- Reemplaza alertas_sistema para el único caso de uso que tenía: el bot le
-- avisa al dueño por WhatsApp directo cuando se queda sin crédito de
-- Anthropic, con un debounce de 15 min — eso lo sigue haciendo el bot
-- mismo, esta tabla es solo el registro para que la pantalla de Alertas del
-- panel lo pueda mostrar también.
create table if not exists public.alertas_eventos (
  id         uuid primary key default gen_random_uuid(),
  client_id  uuid not null references public.clients(id) on delete cascade,
  tipo       text not null,
  detalle    text,
  fecha      date not null,
  hora       text,
  ts         timestamptz not null default now(),
  created_at timestamptz not null default now()
);

alter table public.alertas_eventos enable row level security;
create policy alertas_eventos_service_role on public.alertas_eventos
  for all to service_role using (true) with check (true);

notify pgrst, 'reload schema';
