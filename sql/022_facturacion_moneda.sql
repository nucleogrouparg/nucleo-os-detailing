-- ============================================================
-- Nucleo OS Detailing · schema 022
-- Hasta ahora facturacion_nucleo (sql/003) asumía siempre pesos. Algunos
-- clientes pagan en dólares — se suma la moneda del monto cargado. Default
-- 'ARS' para que lo ya cargado no quede sin clasificar.
-- ============================================================

alter table public.facturacion_nucleo
  add column if not exists moneda text not null default 'ARS' check (moneda in ('ARS', 'USD'));

notify pgrst, 'reload schema';
