-- ============================================================
-- Nucleo OS Detailing · schema 033
-- wa_eco_msg_id (sql/026) guardaba un solo id de confirmación por
-- turno/movimiento, y cada corrección lo PISABA con el mensaje nuevo. Si el
-- registro ya se había corregido antes, citar la confirmación original (o
-- una corrección vieja) dejaba de servir: rdetail-bot respondía "no te
-- reconozco" aunque la cita fuera real (ver turno de Lucas Hernán Pini,
-- 22/12/2026).
--
-- Se reemplaza por un array: cada confirmación que el bot manda se agrega,
-- nunca se borra, así que CUALQUIER mensaje de confirmación que tuvo ese
-- turno/movimiento en toda su historia sirve para citar.
-- ============================================================

alter table public.turnos
  add column if not exists wa_eco_msg_ids text[] not null default '{}';

alter table public.movimientos_negocio
  add column if not exists wa_eco_msg_ids text[] not null default '{}';

update public.turnos
  set wa_eco_msg_ids = array[wa_eco_msg_id]
  where wa_eco_msg_id is not null and wa_eco_msg_ids = '{}';

update public.movimientos_negocio
  set wa_eco_msg_ids = array[wa_eco_msg_id]
  where wa_eco_msg_id is not null and wa_eco_msg_ids = '{}';

alter table public.turnos drop column if exists wa_eco_msg_id;
alter table public.movimientos_negocio drop column if exists wa_eco_msg_id;

notify pgrst, 'reload schema';
