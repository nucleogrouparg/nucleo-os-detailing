-- ============================================================
-- Nucleo OS Detailing · schema 021
-- Los gastos de Núcleo (sql/008) se cargaban todos mezclados, sin distinguir
-- los que se repiten todos los meses (alquiler, sueldos) de los puntuales.
-- Esto suma esa etiqueta. Nullable: los gastos ya cargados quedan "sin
-- clasificar" en vez de romper, y se van completando a mano si hace falta.
-- ============================================================

alter table public.gastos_nucleo
  add column if not exists tipo text check (tipo in ('fijo', 'variable'));

notify pgrst, 'reload schema';
