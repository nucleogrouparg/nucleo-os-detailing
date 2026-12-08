-- ============================================================
-- Nucleo OS Detailing · schema 014
-- Cada cliente puede tener su propio color de marca (RDETAIL quiere el
-- rojo de su panel viejo) sin que eso cambie el violeta de Núcleo para
-- los demás. Si color_primario es null, el panel usa el violeta de
-- siempre — esto es opt-in, no un reemplazo general.
-- ============================================================

alter table public.clients
  add column if not exists color_primario text,
  add column if not exists color_secundario text;

update public.clients
  set color_primario = '#D11F2B', color_secundario = '#A8141F'
  where id = '2ac7e34e-6f65-4d86-9baf-9394fe1f7c05'; -- RDETAIL

notify pgrst, 'reload schema';
