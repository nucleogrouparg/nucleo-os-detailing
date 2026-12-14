-- ============================================================
-- Nucleo OS Detailing · schema 028
-- Checklist de alta de cliente: la mayoría de los 15 pasos (ver
-- PROCESO-ALTA-CLIENTE.md) se puede saber mirando otras tablas que ya
-- existen (user_clients, pauta_config, gastos_fijos,
-- client_google_calendar, clients.bot_api_key, clients.perfil_anthropic_creado)
-- — eso lo calcula api/alta-checklist.js en caliente, nunca se guarda acá.
--
-- Lo único que de verdad no tiene dónde vivir es lo que pasa del lado de
-- rdetail-bot (otro repo, otro server): si ya se creó la instancia de
-- WhatsApp, si se escaneó el QR, si se vinculó el grupo, si se hizo
-- deploy, si se probó y si se avisó al cliente — y algunos datos sueltos
-- que ese proceso necesita (teléfono de WhatsApp del dueño/encargado,
-- nombre del grupo, el slug que se eligió en rdetail-bot) que no tienen
-- columna propia en ningún lado. Todo eso va en este jsonb, a modo de
-- "bloc de notas" del checklist — nunca datos sensibles.
-- ============================================================

alter table public.clients
  add column if not exists pasos_manual_alta jsonb not null default '{}'::jsonb;

notify pgrst, 'reload schema';
